# Change Log - @rushstack/lookup-by-path

This log was last generated on Thu, 31 Dec 2026 01:20:09 GMT and should not be manually modified.

## 0.10.27
Thu, 31 Dec 2026 01:20:09 GMT

_Version update only_

## 0.10.26
Wed, 30 Dec 2026 00:16:39 GMT

_Version update only_

## 0.10.25
Mon, 21 Dec 2026 01:01:45 GMT

_Version update only_

## 0.10.24
Tue, 15 Dec 2026 06:04:48 GMT

_Version update only_

## 0.10.23
Wed, 09 Dec 2026 01:19:41 GMT

_Version update only_

## 0.10.22
Fri, 27 Nov 2026 02:53:51 GMT

_Version update only_

## 0.10.21
Fri, 30 Oct 2026 21:34:21 GMT

_Version update only_

## 0.10.20
Tue, 27 Oct 2026 00:20:25 GMT

_Version update only_

## 0.10.19
Tue, 06 Oct 2026 00:04:37 GMT

_Version update only_

## 0.10.18
Mon, 28 Sep 2026 20:08:27 GMT

_Version update only_

## 0.10.17
Tue, 22 Sep 2026 17:35:41 GMT

_Version update only_

## 0.10.16
Mon, 14 Sep 2026 22:42:32 GMT

_Version update only_

## 0.10.15
Sat, 05 Sep 2026 00:15:08 GMT

_Version update only_

## 0.10.14
Fri, 21 Aug 2026 15:16:34 GMT

_Version update only_

## 0.10.13
Thu, 20 Aug 2026 00:16:38 GMT

### Patches

- Compile package output for ES2022.

## 0.10.12
Fri, 14 Aug 2026 00:18:07 GMT

_Version update only_

## 0.10.11
Tue, 21 Jul 2026 02:53:22 GMT

_Version update only_

## 0.10.10
Fri, 17 Jul 2026 00:16:00 GMT

_Version update only_

## 0.10.9
Thu, 16 Jul 2026 00:16:13 GMT

_Version update only_

## 0.10.8
Sat, 13 Jun 2026 00:16:19 GMT

_Version update only_

## 0.10.7
Mon, 08 Jun 2026 15:15:50 GMT

_Version update only_

## 0.10.6
Mon, 20 Apr 2026 23:31:13 GMT

_Version update only_

## 0.10.5
Mon, 20 Apr 2026 15:15:24 GMT

_Version update only_

## 0.10.4
Sat, 18 Apr 2026 03:47:10 GMT

_Version update only_

## 0.10.3
Sat, 18 Apr 2026 00:15:17 GMT

_Version update only_

## 0.10.2
Fri, 17 Apr 2026 15:14:57 GMT

_Version update only_

## 0.10.1
Fri, 10 Apr 2026 22:46:34 GMT

_Version update only_

## 0.10.0
Thu, 09 Apr 2026 00:15:07 GMT

### Minor changes

- Add `toJson`/`fromJson` methods to `LookupByPath` for serialization/deserialization

## 0.9.10
Sat, 04 Apr 2026 00:14:00 GMT

_Version update only_

## 0.9.9
Wed, 01 Apr 2026 15:13:38 GMT

_Version update only_

## 0.9.8
Tue, 31 Mar 2026 15:14:15 GMT

_Version update only_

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

## 0.8.16
Sat, 07 Feb 2026 01:13:26 GMT

_Version update only_

## 0.8.15
Wed, 04 Feb 2026 20:42:47 GMT

_Version update only_

## 0.8.14
Wed, 04 Feb 2026 16:13:27 GMT

_Version update only_

## 0.8.13
Fri, 30 Jan 2026 01:16:13 GMT

_Version update only_

## 0.8.12
Thu, 08 Jan 2026 01:12:30 GMT

_Version update only_

## 0.8.11
Wed, 07 Jan 2026 01:12:25 GMT

_Version update only_

## 0.8.10
Mon, 05 Jan 2026 16:12:50 GMT

_Version update only_

## 0.8.9
Sat, 06 Dec 2025 01:12:28 GMT

_Version update only_

## 0.8.8
Fri, 21 Nov 2025 16:13:56 GMT

_Version update only_

## 0.8.7
Wed, 12 Nov 2025 01:12:56 GMT

_Version update only_

## 0.8.6
Tue, 04 Nov 2025 08:15:15 GMT

_Version update only_

## 0.8.5
Fri, 24 Oct 2025 00:13:38 GMT

_Version update only_

## 0.8.4
Wed, 22 Oct 2025 00:57:54 GMT

_Version update only_

## 0.8.3
Wed, 08 Oct 2025 00:13:29 GMT

_Version update only_

## 0.8.2
Fri, 03 Oct 2025 20:10:00 GMT

_Version update only_

## 0.8.1
Tue, 30 Sep 2025 23:57:45 GMT

_Version update only_

## 0.8.0
Tue, 30 Sep 2025 20:33:51 GMT

### Minor changes

- Expose `getNodeAtPrefix` API to allow getting nodes with undefined values.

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
Wed, 23 Jul 2025 20:55:57 GMT

_Version update only_

## 0.7.1
Sat, 21 Jun 2025 00:13:15 GMT

_Version update only_

## 0.7.0
Tue, 13 May 2025 20:32:55 GMT

### Minor changes

- Add `deleteSubtree` method.

## 0.6.1
Tue, 13 May 2025 02:09:20 GMT

_Version update only_

## 0.6.0
Thu, 08 May 2025 00:11:15 GMT

### Minor changes

- Add `getFirstDifferenceInCommonNodes` API.
- Expose `tree` accessor on `IReadonlyLookupByPath` for a readonly view of the raw tree.

## 0.5.23
Thu, 01 May 2025 15:11:33 GMT

_Version update only_

## 0.5.22
Thu, 01 May 2025 00:11:12 GMT

_Version update only_

## 0.5.21
Fri, 25 Apr 2025 00:11:32 GMT

_Version update only_

## 0.5.20
Mon, 21 Apr 2025 22:24:25 GMT

_Version update only_

## 0.5.19
Thu, 17 Apr 2025 00:11:21 GMT

_Version update only_

## 0.5.18
Tue, 15 Apr 2025 15:11:58 GMT

_Version update only_

## 0.5.17
Wed, 09 Apr 2025 00:11:03 GMT

_Version update only_

## 0.5.16
Fri, 04 Apr 2025 18:34:35 GMT

_Version update only_

## 0.5.15
Tue, 25 Mar 2025 15:11:16 GMT

_Version update only_

## 0.5.14
Wed, 12 Mar 2025 22:41:36 GMT

_Version update only_

## 0.5.13
Wed, 12 Mar 2025 00:11:32 GMT

_Version update only_

## 0.5.12
Tue, 11 Mar 2025 02:12:34 GMT

_Version update only_

## 0.5.11
Tue, 11 Mar 2025 00:11:25 GMT

_Version update only_

## 0.5.10
Sat, 01 Mar 2025 05:00:09 GMT

_Version update only_

## 0.5.9
Thu, 27 Feb 2025 01:10:39 GMT

_Version update only_

## 0.5.8
Wed, 26 Feb 2025 16:11:12 GMT

_Version update only_

## 0.5.7
Sat, 22 Feb 2025 01:11:12 GMT

_Version update only_

## 0.5.6
Wed, 19 Feb 2025 18:53:48 GMT

_Version update only_

## 0.5.5
Wed, 12 Feb 2025 01:10:52 GMT

_Version update only_

## 0.5.4
Thu, 30 Jan 2025 16:10:36 GMT

_Version update only_

## 0.5.3
Thu, 30 Jan 2025 01:11:42 GMT

_Version update only_

## 0.5.2
Thu, 09 Jan 2025 01:10:10 GMT

_Version update only_

## 0.5.1
Tue, 07 Jan 2025 22:17:32 GMT

_Version update only_

## 0.5.0
Wed, 18 Dec 2024 01:11:33 GMT

### Minor changes

- Update all methods to accept optional override delimiters. Add `size`, `entries(), `get()`, `has()`, `removeItem()`. Make class iterable.
Explicitly exclude `undefined` and `null` from the allowed types for the type parameter `TItem`.

## 0.4.7
Sat, 14 Dec 2024 01:11:07 GMT

_Version update only_

## 0.4.6
Mon, 09 Dec 2024 20:31:43 GMT

_Version update only_

## 0.4.5
Tue, 03 Dec 2024 16:11:08 GMT

_Version update only_

## 0.4.4
Sat, 23 Nov 2024 01:18:55 GMT

_Version update only_

## 0.4.3
Fri, 22 Nov 2024 01:10:43 GMT

_Version update only_

## 0.4.2
Thu, 24 Oct 2024 00:15:48 GMT

_Version update only_

## 0.4.1
Mon, 21 Oct 2024 18:50:10 GMT

_Version update only_

## 0.4.0
Thu, 17 Oct 2024 20:25:42 GMT

### Minor changes

- Add `IReadonlyLookupByPath` interface to help unit tests for functions that consume `LookupByPath`.

## 0.3.2
Thu, 17 Oct 2024 08:35:06 GMT

_Version update only_

## 0.3.1
Tue, 15 Oct 2024 00:12:31 GMT

_Version update only_

## 0.3.0
Thu, 03 Oct 2024 15:11:00 GMT

### Minor changes

- Allow for a map of file paths to arbitrary info to be grouped by the nearest entry in the LookupByPath trie

## 0.2.5
Wed, 02 Oct 2024 00:11:19 GMT

_Version update only_

## 0.2.4
Tue, 01 Oct 2024 00:11:28 GMT

_Version update only_

## 0.2.3
Mon, 30 Sep 2024 15:12:19 GMT

_Version update only_

## 0.2.2
Fri, 13 Sep 2024 00:11:43 GMT

_Version update only_

## 0.2.1
Tue, 10 Sep 2024 20:08:11 GMT

_Version update only_

## 0.2.0
Tue, 27 Aug 2024 15:12:33 GMT

### Minor changes

- Return a linked list of matches in `findLongestPrefixMatch` in the event that multiple prefixes match. The head of the list is the most specific match.

## 0.1.2
Wed, 21 Aug 2024 05:43:04 GMT

_Version update only_

## 0.1.1
Mon, 12 Aug 2024 22:16:04 GMT

_Version update only_

## 0.1.0
Thu, 08 Aug 2024 22:08:25 GMT

### Minor changes

- Extract LookupByPath from @rushstack/rush-lib.

