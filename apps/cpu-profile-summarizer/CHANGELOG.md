# Change Log - @rushstack/cpu-profile-summarizer

This log was last generated on Thu, 31 Dec 2026 01:20:08 GMT and should not be manually modified.

## 0.2.38
Thu, 31 Dec 2026 01:20:08 GMT

_Version update only_

## 0.2.37
Wed, 30 Dec 2026 00:16:39 GMT

_Version update only_

## 0.2.36
Mon, 21 Dec 2026 01:01:45 GMT

_Version update only_

## 0.2.35
Tue, 15 Dec 2026 06:04:48 GMT

_Version update only_

## 0.2.34
Wed, 09 Dec 2026 01:19:41 GMT

_Version update only_

## 0.2.33
Fri, 27 Nov 2026 02:53:51 GMT

_Version update only_

## 0.2.32
Fri, 30 Oct 2026 21:34:20 GMT

_Version update only_

## 0.2.31
Tue, 27 Oct 2026 00:20:25 GMT

_Version update only_

## 0.2.30
Tue, 06 Oct 2026 00:04:37 GMT

_Version update only_

## 0.2.29
Mon, 28 Sep 2026 20:08:26 GMT

_Version update only_

## 0.2.28
Tue, 22 Sep 2026 17:35:41 GMT

_Version update only_

## 0.2.27
Mon, 14 Sep 2026 22:42:32 GMT

_Version update only_

## 0.2.26
Sat, 05 Sep 2026 00:15:08 GMT

_Version update only_

## 0.2.25
Fri, 21 Aug 2026 15:16:34 GMT

_Version update only_

## 0.2.24
Thu, 20 Aug 2026 00:16:38 GMT

_Version update only_

## 0.2.23
Fri, 14 Aug 2026 00:18:07 GMT

_Version update only_

## 0.2.22
Tue, 21 Jul 2026 02:53:22 GMT

_Version update only_

## 0.2.21
Fri, 17 Jul 2026 00:15:59 GMT

_Version update only_

## 0.2.20
Thu, 16 Jul 2026 00:16:13 GMT

_Version update only_

## 0.2.19
Sat, 13 Jun 2026 00:16:19 GMT

_Version update only_

## 0.2.18
Mon, 08 Jun 2026 15:15:49 GMT

_Version update only_

## 0.2.17
Mon, 20 Apr 2026 23:31:13 GMT

_Version update only_

## 0.2.16
Mon, 20 Apr 2026 15:15:24 GMT

_Version update only_

## 0.2.15
Sat, 18 Apr 2026 03:47:09 GMT

_Version update only_

## 0.2.14
Sat, 18 Apr 2026 00:15:16 GMT

_Version update only_

## 0.2.13
Fri, 17 Apr 2026 15:14:57 GMT

_Version update only_

## 0.2.12
Fri, 10 Apr 2026 22:46:34 GMT

_Version update only_

## 0.2.11
Thu, 09 Apr 2026 00:15:07 GMT

_Version update only_

## 0.2.10
Sat, 04 Apr 2026 00:14:00 GMT

_Version update only_

## 0.2.9
Wed, 01 Apr 2026 15:13:38 GMT

_Version update only_

## 0.2.8
Tue, 31 Mar 2026 15:14:15 GMT

_Version update only_

## 0.2.7
Mon, 09 Mar 2026 15:14:08 GMT

_Version update only_

## 0.2.6
Wed, 25 Feb 2026 21:39:42 GMT

_Version update only_

## 0.2.5
Wed, 25 Feb 2026 00:34:29 GMT

_Version update only_

## 0.2.4
Tue, 24 Feb 2026 01:13:27 GMT

_Version update only_

## 0.2.3
Mon, 23 Feb 2026 00:42:21 GMT

_Version update only_

## 0.2.2
Fri, 20 Feb 2026 16:14:49 GMT

_Version update only_

## 0.2.1
Fri, 20 Feb 2026 00:15:04 GMT

### Patches

- Add `"node"` condition before `"import"` in the `"exports"` map so that Node.js uses the CJS output (which handles extensionless imports), while bundlers still use ESM via `"import"`. Fixes https://github.com/microsoft/rushstack/issues/5644.

## 0.2.0
Thu, 19 Feb 2026 00:04:52 GMT

### Minor changes

- Normalize package layout. CommonJS is now under `lib-commonjs`, DTS is now under `lib-dts`, and ESM is now under `lib-esm`. Imports to `lib` still work as before, handled by the `"exports"` field in `package.json`.

## 0.1.43
Sat, 07 Feb 2026 01:13:26 GMT

_Version update only_

## 0.1.42
Wed, 04 Feb 2026 20:42:47 GMT

_Version update only_

## 0.1.41
Wed, 04 Feb 2026 16:13:27 GMT

_Version update only_

## 0.1.40
Fri, 30 Jan 2026 01:16:13 GMT

_Version update only_

## 0.1.39
Thu, 08 Jan 2026 01:12:30 GMT

_Version update only_

## 0.1.38
Wed, 07 Jan 2026 01:12:24 GMT

_Version update only_

## 0.1.37
Mon, 05 Jan 2026 16:12:49 GMT

_Version update only_

## 0.1.36
Sat, 06 Dec 2025 01:12:28 GMT

_Version update only_

## 0.1.35
Fri, 21 Nov 2025 16:13:56 GMT

_Version update only_

## 0.1.34
Wed, 12 Nov 2025 01:12:56 GMT

_Version update only_

## 0.1.33
Tue, 04 Nov 2025 08:15:14 GMT

_Version update only_

## 0.1.32
Fri, 24 Oct 2025 00:13:38 GMT

_Version update only_

## 0.1.31
Wed, 22 Oct 2025 00:57:54 GMT

_Version update only_

## 0.1.30
Wed, 08 Oct 2025 00:13:29 GMT

_Version update only_

## 0.1.29
Fri, 03 Oct 2025 20:10:00 GMT

_Version update only_

## 0.1.28
Tue, 30 Sep 2025 23:57:45 GMT

_Version update only_

## 0.1.27
Tue, 30 Sep 2025 20:33:51 GMT

_Version update only_

## 0.1.26
Fri, 12 Sep 2025 15:13:07 GMT

_Version update only_

## 0.1.25
Thu, 11 Sep 2025 00:22:31 GMT

_Version update only_

## 0.1.24
Tue, 19 Aug 2025 20:45:02 GMT

_Version update only_

## 0.1.23
Fri, 01 Aug 2025 00:12:48 GMT

_Version update only_

## 0.1.22
Wed, 23 Jul 2025 20:55:57 GMT

_Version update only_

## 0.1.21
Sat, 21 Jun 2025 00:13:15 GMT

_Version update only_

## 0.1.20
Tue, 13 May 2025 02:09:20 GMT

_Version update only_

## 0.1.19
Thu, 01 May 2025 15:11:33 GMT

_Version update only_

## 0.1.18
Thu, 01 May 2025 00:11:12 GMT

_Version update only_

## 0.1.17
Fri, 25 Apr 2025 00:11:32 GMT

_Version update only_

## 0.1.16
Mon, 21 Apr 2025 22:24:25 GMT

_Version update only_

## 0.1.15
Thu, 17 Apr 2025 00:11:21 GMT

_Version update only_

## 0.1.14
Tue, 15 Apr 2025 15:11:57 GMT

_Version update only_

## 0.1.13
Wed, 09 Apr 2025 00:11:03 GMT

_Version update only_

## 0.1.12
Fri, 04 Apr 2025 18:34:35 GMT

_Version update only_

## 0.1.11
Tue, 25 Mar 2025 15:11:15 GMT

_Version update only_

## 0.1.10
Wed, 12 Mar 2025 22:41:36 GMT

_Version update only_

## 0.1.9
Wed, 12 Mar 2025 00:11:31 GMT

_Version update only_

## 0.1.8
Tue, 11 Mar 2025 02:12:33 GMT

_Version update only_

## 0.1.7
Tue, 11 Mar 2025 00:11:25 GMT

_Version update only_

## 0.1.6
Sat, 01 Mar 2025 05:00:09 GMT

_Version update only_

## 0.1.5
Thu, 27 Feb 2025 01:10:39 GMT

_Version update only_

## 0.1.4
Wed, 26 Feb 2025 16:11:11 GMT

_Version update only_

## 0.1.3
Sat, 22 Feb 2025 01:11:12 GMT

_Version update only_

## 0.1.2
Wed, 19 Feb 2025 18:53:48 GMT

_Version update only_

## 0.1.1
Wed, 12 Feb 2025 01:10:52 GMT

_Version update only_

## 0.1.0
Sat, 08 Feb 2025 01:10:27 GMT

### Minor changes

- Add new command line tool for summarizing data across a collection of .cpuprofile files.

