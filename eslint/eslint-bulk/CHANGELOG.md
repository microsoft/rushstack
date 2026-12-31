# Change Log - @rushstack/eslint-bulk

This log was last generated on Thu, 31 Dec 2026 01:20:09 GMT and should not be manually modified.

## 0.5.38
Thu, 31 Dec 2026 01:20:09 GMT

_Version update only_

## 0.5.37
Wed, 30 Dec 2026 00:16:39 GMT

_Version update only_

## 0.5.36
Mon, 21 Dec 2026 01:01:45 GMT

_Version update only_

## 0.5.35
Tue, 15 Dec 2026 06:04:48 GMT

_Version update only_

## 0.5.34
Wed, 09 Dec 2026 01:19:41 GMT

_Version update only_

## 0.5.33
Fri, 27 Nov 2026 02:53:51 GMT

_Version update only_

## 0.5.32
Fri, 30 Oct 2026 21:34:21 GMT

_Version update only_

## 0.5.31
Tue, 27 Oct 2026 00:20:25 GMT

_Version update only_

## 0.5.30
Tue, 06 Oct 2026 00:04:37 GMT

_Version update only_

## 0.5.29
Mon, 28 Sep 2026 20:08:27 GMT

_Version update only_

## 0.5.28
Tue, 22 Sep 2026 17:35:41 GMT

_Version update only_

## 0.5.27
Mon, 14 Sep 2026 22:42:32 GMT

_Version update only_

## 0.5.26
Sat, 05 Sep 2026 00:15:08 GMT

_Version update only_

## 0.5.25
Fri, 21 Aug 2026 15:16:34 GMT

_Version update only_

## 0.5.24
Thu, 20 Aug 2026 00:16:38 GMT

_Version update only_

## 0.5.23
Fri, 14 Aug 2026 00:18:07 GMT

_Version update only_

## 0.5.22
Tue, 21 Jul 2026 02:53:23 GMT

_Version update only_

## 0.5.21
Fri, 17 Jul 2026 00:16:00 GMT

_Version update only_

## 0.5.20
Thu, 16 Jul 2026 00:16:13 GMT

_Version update only_

## 0.5.19
Sat, 13 Jun 2026 00:16:19 GMT

_Version update only_

## 0.5.18
Mon, 08 Jun 2026 15:15:50 GMT

_Version update only_

## 0.5.17
Mon, 20 Apr 2026 23:31:13 GMT

_Version update only_

## 0.5.16
Mon, 20 Apr 2026 15:15:24 GMT

_Version update only_

## 0.5.15
Sat, 18 Apr 2026 03:47:10 GMT

_Version update only_

## 0.5.14
Sat, 18 Apr 2026 00:15:17 GMT

_Version update only_

## 0.5.13
Fri, 17 Apr 2026 15:14:57 GMT

_Version update only_

## 0.5.12
Fri, 10 Apr 2026 22:46:34 GMT

_Version update only_

## 0.5.11
Thu, 09 Apr 2026 00:15:07 GMT

_Version update only_

## 0.5.10
Sat, 04 Apr 2026 00:14:00 GMT

_Version update only_

## 0.5.9
Wed, 01 Apr 2026 15:13:38 GMT

_Version update only_

## 0.5.8
Tue, 31 Mar 2026 15:14:15 GMT

_Version update only_

## 0.5.7
Mon, 09 Mar 2026 15:14:08 GMT

_Version update only_

## 0.5.6
Wed, 25 Feb 2026 21:39:42 GMT

_Version update only_

## 0.5.5
Wed, 25 Feb 2026 00:34:29 GMT

_Version update only_

## 0.5.4
Tue, 24 Feb 2026 01:13:27 GMT

_Version update only_

## 0.5.3
Mon, 23 Feb 2026 00:42:21 GMT

_Version update only_

## 0.5.2
Fri, 20 Feb 2026 16:14:49 GMT

_Version update only_

## 0.5.1
Fri, 20 Feb 2026 00:15:04 GMT

### Patches

- Add `"node"` condition before `"import"` in the `"exports"` map so that Node.js uses the CJS output (which handles extensionless imports), while bundlers still use ESM via `"import"`. Fixes https://github.com/microsoft/rushstack/issues/5644.

## 0.5.0
Thu, 19 Feb 2026 00:04:52 GMT

### Minor changes

- Normalize package layout. CommonJS is now under `lib-commonjs`, DTS is now under `lib-dts`, and ESM is now under `lib-esm`. Imports to `lib` still work as before, handled by the `"exports"` field in `package.json`.

## 0.4.15
Sat, 07 Feb 2026 01:13:26 GMT

_Version update only_

## 0.4.14
Wed, 04 Feb 2026 20:42:47 GMT

_Version update only_

## 0.4.13
Wed, 04 Feb 2026 16:13:27 GMT

_Version update only_

## 0.4.12
Fri, 30 Jan 2026 01:16:13 GMT

_Version update only_

## 0.4.11
Thu, 08 Jan 2026 01:12:30 GMT

_Version update only_

## 0.4.10
Wed, 07 Jan 2026 01:12:25 GMT

_Version update only_

## 0.4.9
Mon, 05 Jan 2026 16:12:49 GMT

_Version update only_

## 0.4.8
Sat, 06 Dec 2025 01:12:28 GMT

_Version update only_

## 0.4.7
Fri, 21 Nov 2025 16:13:56 GMT

_Version update only_

## 0.4.6
Wed, 12 Nov 2025 01:57:54 GMT

_Version update only_

## 0.4.5
Wed, 12 Nov 2025 01:12:56 GMT

_Version update only_

## 0.4.4
Tue, 04 Nov 2025 08:15:15 GMT

_Version update only_

## 0.4.3
Fri, 24 Oct 2025 11:22:09 GMT

_Version update only_

## 0.4.2
Fri, 24 Oct 2025 00:13:38 GMT

_Version update only_

## 0.4.1
Wed, 22 Oct 2025 00:57:54 GMT

_Version update only_

## 0.4.0
Mon, 13 Oct 2025 15:13:02 GMT

### Minor changes

- Bump `eslint` to `~9.37.0` and the `@typescript-eslint/*` packages to `~8.46.0`.

## 0.3.1
Wed, 08 Oct 2025 00:13:29 GMT

_Version update only_

## 0.3.0
Fri, 03 Oct 2025 20:09:59 GMT

### Minor changes

- Normalize import of builtin modules to use the `node:` protocol.

## 0.2.7
Tue, 30 Sep 2025 23:57:45 GMT

_Version update only_

## 0.2.6
Tue, 30 Sep 2025 20:33:51 GMT

_Version update only_

## 0.2.5
Fri, 12 Sep 2025 15:13:07 GMT

_Version update only_

## 0.2.4
Thu, 11 Sep 2025 00:22:31 GMT

_Version update only_

## 0.2.3
Tue, 19 Aug 2025 20:45:02 GMT

_Version update only_

## 0.2.2
Fri, 01 Aug 2025 00:12:49 GMT

_Version update only_

## 0.2.1
Wed, 23 Jul 2025 20:55:57 GMT

_Version update only_

## 0.2.0
Thu, 26 Jun 2025 18:57:04 GMT

### Minor changes

- Update for compatibility with ESLint flat configuration files

## 0.1.95
Sat, 21 Jun 2025 00:13:15 GMT

_Version update only_

## 0.1.94
Tue, 13 May 2025 02:09:20 GMT

_Version update only_

## 0.1.93
Thu, 01 May 2025 15:11:33 GMT

_Version update only_

## 0.1.92
Thu, 01 May 2025 00:11:12 GMT

_Version update only_

## 0.1.91
Fri, 25 Apr 2025 00:11:32 GMT

_Version update only_

## 0.1.90
Mon, 21 Apr 2025 22:24:25 GMT

_Version update only_

## 0.1.89
Thu, 17 Apr 2025 00:11:21 GMT

_Version update only_

## 0.1.88
Tue, 15 Apr 2025 15:11:57 GMT

_Version update only_

## 0.1.87
Wed, 09 Apr 2025 00:11:03 GMT

_Version update only_

## 0.1.86
Fri, 04 Apr 2025 18:34:35 GMT

_Version update only_

## 0.1.85
Tue, 25 Mar 2025 15:11:16 GMT

_Version update only_

## 0.1.84
Wed, 12 Mar 2025 22:41:36 GMT

_Version update only_

## 0.1.83
Wed, 12 Mar 2025 00:11:32 GMT

_Version update only_

## 0.1.82
Tue, 11 Mar 2025 02:12:34 GMT

_Version update only_

## 0.1.81
Tue, 11 Mar 2025 00:11:25 GMT

_Version update only_

## 0.1.80
Sat, 01 Mar 2025 05:00:09 GMT

_Version update only_

## 0.1.79
Thu, 27 Feb 2025 01:10:39 GMT

_Version update only_

## 0.1.78
Wed, 26 Feb 2025 16:11:11 GMT

_Version update only_

## 0.1.77
Sat, 22 Feb 2025 01:11:12 GMT

_Version update only_

## 0.1.76
Wed, 19 Feb 2025 18:53:48 GMT

_Version update only_

## 0.1.75
Wed, 12 Feb 2025 01:10:52 GMT

_Version update only_

## 0.1.74
Thu, 30 Jan 2025 16:10:36 GMT

_Version update only_

## 0.1.73
Thu, 30 Jan 2025 01:11:42 GMT

_Version update only_

## 0.1.72
Thu, 09 Jan 2025 01:10:10 GMT

_Version update only_

## 0.1.71
Tue, 07 Jan 2025 22:17:32 GMT

_Version update only_

## 0.1.70
Sat, 14 Dec 2024 01:11:07 GMT

_Version update only_

## 0.1.69
Mon, 09 Dec 2024 20:31:43 GMT

_Version update only_

## 0.1.68
Tue, 03 Dec 2024 16:11:08 GMT

_Version update only_

## 0.1.67
Sat, 23 Nov 2024 01:18:55 GMT

_Version update only_

## 0.1.66
Fri, 22 Nov 2024 01:10:43 GMT

_Version update only_

## 0.1.65
Thu, 24 Oct 2024 00:15:48 GMT

_Version update only_

## 0.1.64
Mon, 21 Oct 2024 18:50:10 GMT

_Version update only_

## 0.1.63
Thu, 17 Oct 2024 08:35:06 GMT

_Version update only_

## 0.1.62
Tue, 15 Oct 2024 00:12:31 GMT

_Version update only_

## 0.1.61
Wed, 02 Oct 2024 00:11:19 GMT

_Version update only_

## 0.1.60
Tue, 01 Oct 2024 00:11:28 GMT

_Version update only_

## 0.1.59
Mon, 30 Sep 2024 15:12:19 GMT

_Version update only_

## 0.1.58
Fri, 13 Sep 2024 00:11:43 GMT

_Version update only_

## 0.1.57
Tue, 10 Sep 2024 20:08:11 GMT

_Version update only_

## 0.1.56
Wed, 21 Aug 2024 05:43:04 GMT

_Version update only_

## 0.1.55
Mon, 12 Aug 2024 22:16:04 GMT

_Version update only_

## 0.1.54
Fri, 02 Aug 2024 17:26:42 GMT

_Version update only_

## 0.1.53
Sat, 27 Jul 2024 00:10:27 GMT

### Patches

- Include CHANGELOG.md in published releases again

## 0.1.52
Wed, 24 Jul 2024 00:12:14 GMT

_Version update only_

## 0.1.51
Wed, 17 Jul 2024 06:55:09 GMT

_Version update only_

## 0.1.50
Wed, 17 Jul 2024 00:11:19 GMT

_Version update only_

## 0.1.49
Tue, 16 Jul 2024 00:36:21 GMT

_Version update only_

## 0.1.48
Thu, 27 Jun 2024 21:01:36 GMT

_Version update only_

## 0.1.47
Mon, 03 Jun 2024 23:43:15 GMT

_Version update only_

## 0.1.46
Thu, 30 May 2024 00:13:05 GMT

_Version update only_

## 0.1.45
Wed, 29 May 2024 02:03:50 GMT

_Version update only_

## 0.1.44
Wed, 29 May 2024 00:10:52 GMT

_Version update only_

## 0.1.43
Tue, 28 May 2024 15:10:09 GMT

_Version update only_

## 0.1.42
Tue, 28 May 2024 00:09:47 GMT

_Version update only_

## 0.1.41
Sat, 25 May 2024 04:54:07 GMT

_Version update only_

## 0.1.40
Fri, 24 May 2024 00:15:08 GMT

_Version update only_

## 0.1.39
Thu, 23 May 2024 02:26:56 GMT

_Version update only_

## 0.1.38
Thu, 16 May 2024 15:10:22 GMT

_Version update only_

## 0.1.37
Wed, 15 May 2024 23:42:58 GMT

_Version update only_

## 0.1.36
Wed, 15 May 2024 06:04:17 GMT

_Version update only_

## 0.1.35
Sat, 11 May 2024 00:12:09 GMT

### Patches

- Fix an issue where the tool will not correctly execute if the installed eslint path contains a space.

## 0.1.34
Fri, 10 May 2024 05:33:34 GMT

_Version update only_

## 0.1.33
Wed, 08 May 2024 22:23:50 GMT

_Version update only_

## 0.1.32
Mon, 06 May 2024 15:11:04 GMT

_Version update only_

## 0.1.31
Wed, 10 Apr 2024 15:10:09 GMT

_Version update only_

## 0.1.30
Tue, 09 Apr 2024 18:08:23 GMT

### Patches

- Attempt to resolve eslint as a dependency of the current project before falling back to a globally-installed copy.

## 0.1.29
Tue, 19 Mar 2024 15:10:18 GMT

_Version update only_

## 0.1.28
Fri, 15 Mar 2024 00:12:40 GMT

_Version update only_

## 0.1.27
Tue, 05 Mar 2024 01:19:24 GMT

_Version update only_

## 0.1.26
Sun, 03 Mar 2024 20:58:13 GMT

_Version update only_

## 0.1.25
Sat, 02 Mar 2024 02:22:24 GMT

_Version update only_

## 0.1.24
Fri, 01 Mar 2024 01:10:08 GMT

_Version update only_

## 0.1.23
Thu, 29 Feb 2024 07:11:45 GMT

_Version update only_

## 0.1.22
Wed, 28 Feb 2024 16:09:27 GMT

_Version update only_

## 0.1.21
Sat, 24 Feb 2024 23:02:51 GMT

_Version update only_

## 0.1.20
Thu, 22 Feb 2024 01:36:09 GMT

_Version update only_

## 0.1.19
Wed, 21 Feb 2024 21:45:28 GMT

_Version update only_

## 0.1.18
Wed, 21 Feb 2024 08:55:47 GMT

_Version update only_

## 0.1.17
Tue, 20 Feb 2024 21:45:10 GMT

_Version update only_

## 0.1.16
Tue, 20 Feb 2024 16:10:53 GMT

_Version update only_

## 0.1.15
Mon, 19 Feb 2024 21:54:27 GMT

_Version update only_

## 0.1.14
Sat, 17 Feb 2024 06:24:35 GMT

_Version update only_

## 0.1.13
Thu, 08 Feb 2024 01:09:21 GMT

_Version update only_

## 0.1.12
Wed, 07 Feb 2024 01:11:18 GMT

_Version update only_

## 0.1.11
Mon, 05 Feb 2024 23:46:52 GMT

_Version update only_

## 0.1.10
Thu, 25 Jan 2024 23:03:57 GMT

### Patches

- Some minor documentation updates

## 0.1.9
Thu, 25 Jan 2024 01:09:30 GMT

_Version update only_

## 0.1.8
Wed, 24 Jan 2024 07:38:34 GMT

### Patches

- Update documentation

## 0.1.7
Tue, 23 Jan 2024 20:12:58 GMT

_Version update only_

## 0.1.6
Tue, 23 Jan 2024 16:15:06 GMT

_Version update only_

## 0.1.5
Tue, 16 Jan 2024 18:30:11 GMT

_Version update only_

## 0.1.4
Wed, 03 Jan 2024 00:31:18 GMT

_Version update only_

## 0.1.3
Wed, 20 Dec 2023 01:09:46 GMT

_Version update only_

## 0.1.2
Thu, 07 Dec 2023 03:44:13 GMT

_Version update only_

## 0.1.1
Tue, 05 Dec 2023 01:10:16 GMT

_Version update only_

## 0.1.0
Wed, 22 Nov 2023 01:45:18 GMT

### Minor changes

- Initial release of `@rushstack/eslint-bulk` package

