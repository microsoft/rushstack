# Change Log - @rushstack/mcp-server

This log was last generated on Thu, 31 Dec 2026 01:20:09 GMT and should not be manually modified.

## 0.4.38
Thu, 31 Dec 2026 01:20:09 GMT

_Version update only_

## 0.4.37
Wed, 30 Dec 2026 00:16:39 GMT

_Version update only_

## 0.4.36
Mon, 21 Dec 2026 01:01:45 GMT

_Version update only_

## 0.4.35
Tue, 15 Dec 2026 06:04:48 GMT

_Version update only_

## 0.4.34
Wed, 09 Dec 2026 01:19:41 GMT

_Version update only_

## 0.4.33
Fri, 27 Nov 2026 02:53:51 GMT

_Version update only_

## 0.4.32
Fri, 30 Oct 2026 21:34:21 GMT

_Version update only_

## 0.4.31
Tue, 27 Oct 2026 00:20:25 GMT

_Version update only_

## 0.4.30
Tue, 06 Oct 2026 00:04:37 GMT

_Version update only_

## 0.4.29
Mon, 28 Sep 2026 20:08:27 GMT

_Version update only_

## 0.4.28
Tue, 22 Sep 2026 17:35:41 GMT

_Version update only_

## 0.4.27
Mon, 14 Sep 2026 22:42:32 GMT

_Version update only_

## 0.4.26
Sat, 05 Sep 2026 00:15:08 GMT

_Version update only_

## 0.4.25
Fri, 21 Aug 2026 15:16:34 GMT

_Version update only_

## 0.4.24
Thu, 20 Aug 2026 00:16:38 GMT

_Version update only_

## 0.4.23
Fri, 14 Aug 2026 00:18:07 GMT

_Version update only_

## 0.4.22
Tue, 21 Jul 2026 02:53:22 GMT

_Version update only_

## 0.4.21
Fri, 17 Jul 2026 00:16:00 GMT

_Version update only_

## 0.4.20
Thu, 16 Jul 2026 00:16:13 GMT

_Version update only_

## 0.4.19
Sat, 13 Jun 2026 00:16:19 GMT

_Version update only_

## 0.4.18
Mon, 08 Jun 2026 15:15:50 GMT

_Version update only_

## 0.4.17
Mon, 20 Apr 2026 23:31:13 GMT

_Version update only_

## 0.4.16
Mon, 20 Apr 2026 15:15:24 GMT

_Version update only_

## 0.4.15
Sat, 18 Apr 2026 03:47:10 GMT

_Version update only_

## 0.4.14
Sat, 18 Apr 2026 00:15:17 GMT

_Version update only_

## 0.4.13
Fri, 17 Apr 2026 15:14:57 GMT

_Version update only_

## 0.4.12
Fri, 10 Apr 2026 22:46:34 GMT

_Version update only_

## 0.4.11
Thu, 09 Apr 2026 00:15:07 GMT

_Version update only_

## 0.4.10
Sat, 04 Apr 2026 00:14:00 GMT

_Version update only_

## 0.4.9
Wed, 01 Apr 2026 15:13:38 GMT

_Version update only_

## 0.4.8
Tue, 31 Mar 2026 15:14:15 GMT

_Version update only_

## 0.4.7
Mon, 09 Mar 2026 15:14:08 GMT

_Version update only_

## 0.4.6
Wed, 25 Feb 2026 21:39:42 GMT

_Version update only_

## 0.4.5
Wed, 25 Feb 2026 00:34:30 GMT

_Version update only_

## 0.4.4
Tue, 24 Feb 2026 01:13:27 GMT

_Version update only_

## 0.4.3
Mon, 23 Feb 2026 00:42:21 GMT

_Version update only_

## 0.4.2
Fri, 20 Feb 2026 16:14:49 GMT

_Version update only_

## 0.4.1
Fri, 20 Feb 2026 00:15:04 GMT

### Patches

- Add `"node"` condition before `"import"` in the `"exports"` map so that Node.js uses the CJS output (which handles extensionless imports), while bundlers still use ESM via `"import"`. Fixes https://github.com/microsoft/rushstack/issues/5644.

## 0.4.0
Thu, 19 Feb 2026 00:04:53 GMT

### Minor changes

- Normalize package layout. CommonJS is now under `lib-commonjs`, DTS is now under `lib-dts`, and ESM is now under `lib-esm`. Imports to `lib` still work as before, handled by the `"exports"` field in `package.json`.

## 0.3.14
Sat, 07 Feb 2026 01:13:26 GMT

_Version update only_

## 0.3.13
Wed, 04 Feb 2026 20:42:47 GMT

_Version update only_

## 0.3.12
Wed, 04 Feb 2026 16:13:27 GMT

_Version update only_

## 0.3.11
Fri, 30 Jan 2026 01:16:13 GMT

_Version update only_

## 0.3.10
Thu, 08 Jan 2026 01:12:30 GMT

_Version update only_

## 0.3.9
Wed, 07 Jan 2026 01:12:25 GMT

_Version update only_

## 0.3.8
Mon, 05 Jan 2026 16:12:49 GMT

_Version update only_

## 0.3.7
Sat, 06 Dec 2025 01:12:28 GMT

_Version update only_

## 0.3.6
Fri, 21 Nov 2025 16:13:56 GMT

_Version update only_

## 0.3.5
Wed, 12 Nov 2025 01:12:56 GMT

_Version update only_

## 0.3.4
Tue, 04 Nov 2025 08:15:15 GMT

_Version update only_

## 0.3.3
Fri, 24 Oct 2025 00:13:38 GMT

_Version update only_

## 0.3.2
Wed, 22 Oct 2025 00:57:54 GMT

_Version update only_

## 0.3.1
Wed, 08 Oct 2025 00:13:29 GMT

_Version update only_

## 0.3.0
Fri, 03 Oct 2025 20:09:59 GMT

### Minor changes

- Normalize import of builtin modules to use the `node:` protocol.

## 0.2.10
Tue, 30 Sep 2025 23:57:45 GMT

_Version update only_

## 0.2.9
Tue, 30 Sep 2025 20:33:51 GMT

_Version update only_

## 0.2.8
Fri, 12 Sep 2025 15:13:07 GMT

_Version update only_

## 0.2.7
Thu, 11 Sep 2025 00:22:31 GMT

_Version update only_

## 0.2.6
Tue, 19 Aug 2025 20:45:02 GMT

_Version update only_

## 0.2.5
Fri, 01 Aug 2025 00:12:49 GMT

_Version update only_

## 0.2.4
Wed, 23 Jul 2025 20:55:57 GMT

_Version update only_

## 0.2.3
Sat, 21 Jun 2025 00:13:15 GMT

_Version update only_

## 0.2.2
Sat, 14 Jun 2025 00:11:30 GMT

### Patches

- Move the `rush docs` tool to a plugin package `@rushstack/rush-mcp-docs-plugin`

## 0.2.1
Fri, 06 Jun 2025 08:20:18 GMT

### Patches

- Fix some errors when loading plugins

## 0.2.0
Fri, 06 Jun 2025 00:11:09 GMT

### Minor changes

- Introduce a plugin system for custom MCP tools

## 0.1.8
Thu, 29 May 2025 15:10:58 GMT

### Patches

- Update the rush mcp server README.md document

## 0.1.7
Tue, 13 May 2025 02:09:20 GMT

_Version update only_

## 0.1.6
Wed, 07 May 2025 15:11:17 GMT

### Patches

- Follow-ups to #5215

## 0.1.5
Fri, 02 May 2025 15:11:29 GMT

### Patches

- Add more tools to mcp server

## 0.1.4
Thu, 01 May 2025 15:11:33 GMT

_Version update only_

## 0.1.3
Thu, 01 May 2025 00:11:12 GMT

_Version update only_

## 0.1.2
Fri, 25 Apr 2025 00:11:32 GMT

_Version update only_

## 0.1.1
Mon, 21 Apr 2025 22:24:25 GMT

_Version update only_

## 0.1.0
Thu, 17 Apr 2025 15:11:16 GMT

### Minor changes

- Init rush mcp server project

