# Change Log - @rushstack/stream-collator

This log was last generated on Thu, 31 Dec 2026 01:20:09 GMT and should not be manually modified.

## 4.2.38
Thu, 31 Dec 2026 01:20:09 GMT

_Version update only_

## 4.2.37
Wed, 30 Dec 2026 00:16:39 GMT

_Version update only_

## 4.2.36
Mon, 21 Dec 2026 01:01:45 GMT

_Version update only_

## 4.2.35
Tue, 15 Dec 2026 06:04:48 GMT

_Version update only_

## 4.2.34
Wed, 09 Dec 2026 01:19:41 GMT

_Version update only_

## 4.2.33
Fri, 27 Nov 2026 02:53:51 GMT

_Version update only_

## 4.2.32
Fri, 30 Oct 2026 21:34:21 GMT

_Version update only_

## 4.2.31
Tue, 27 Oct 2026 00:20:25 GMT

_Version update only_

## 4.2.30
Tue, 06 Oct 2026 00:04:37 GMT

_Version update only_

## 4.2.29
Mon, 28 Sep 2026 20:08:27 GMT

_Version update only_

## 4.2.28
Tue, 22 Sep 2026 17:35:41 GMT

_Version update only_

## 4.2.27
Mon, 14 Sep 2026 22:42:32 GMT

_Version update only_

## 4.2.26
Sat, 05 Sep 2026 00:15:08 GMT

_Version update only_

## 4.2.25
Fri, 21 Aug 2026 15:16:35 GMT

_Version update only_

## 4.2.24
Thu, 20 Aug 2026 00:16:38 GMT

_Version update only_

## 4.2.23
Fri, 14 Aug 2026 00:18:07 GMT

_Version update only_

## 4.2.22
Tue, 21 Jul 2026 02:53:22 GMT

_Version update only_

## 4.2.21
Fri, 17 Jul 2026 00:16:00 GMT

_Version update only_

## 4.2.20
Thu, 16 Jul 2026 00:16:13 GMT

_Version update only_

## 4.2.19
Sat, 13 Jun 2026 00:16:19 GMT

_Version update only_

## 4.2.18
Mon, 08 Jun 2026 15:15:50 GMT

_Version update only_

## 4.2.17
Mon, 20 Apr 2026 23:31:13 GMT

_Version update only_

## 4.2.16
Mon, 20 Apr 2026 15:15:25 GMT

_Version update only_

## 4.2.15
Sat, 18 Apr 2026 03:47:10 GMT

_Version update only_

## 4.2.14
Sat, 18 Apr 2026 00:15:17 GMT

_Version update only_

## 4.2.13
Fri, 17 Apr 2026 15:14:57 GMT

_Version update only_

## 4.2.12
Fri, 10 Apr 2026 22:46:35 GMT

_Version update only_

## 4.2.11
Thu, 09 Apr 2026 00:15:07 GMT

_Version update only_

## 4.2.10
Sat, 04 Apr 2026 00:14:00 GMT

_Version update only_

## 4.2.9
Wed, 01 Apr 2026 15:13:39 GMT

_Version update only_

## 4.2.8
Tue, 31 Mar 2026 15:14:15 GMT

_Version update only_

## 4.2.7
Mon, 09 Mar 2026 15:14:08 GMT

_Version update only_

## 4.2.6
Wed, 25 Feb 2026 21:39:42 GMT

_Version update only_

## 4.2.5
Wed, 25 Feb 2026 00:34:30 GMT

_Version update only_

## 4.2.4
Tue, 24 Feb 2026 01:13:27 GMT

_Version update only_

## 4.2.3
Mon, 23 Feb 2026 00:42:21 GMT

_Version update only_

## 4.2.2
Fri, 20 Feb 2026 16:14:49 GMT

_Version update only_

## 4.2.1
Fri, 20 Feb 2026 00:15:04 GMT

### Patches

- Add `"node"` condition before `"import"` in the `"exports"` map so that Node.js uses the CJS output (which handles extensionless imports), while bundlers still use ESM via `"import"`. Fixes https://github.com/microsoft/rushstack/issues/5644.

## 4.2.0
Thu, 19 Feb 2026 00:04:53 GMT

### Minor changes

- Normalize package layout. CommonJS is now under `lib-commonjs`, DTS is now under `lib-dts`, and ESM is now under `lib-esm`. Imports to `lib` still work as before, handled by the `"exports"` field in `package.json`.

## 4.1.126
Sat, 07 Feb 2026 01:13:26 GMT

_Version update only_

## 4.1.125
Wed, 04 Feb 2026 20:42:47 GMT

_Version update only_

## 4.1.124
Wed, 04 Feb 2026 16:13:27 GMT

_Version update only_

## 4.1.123
Fri, 30 Jan 2026 01:16:13 GMT

_Version update only_

## 4.1.122
Thu, 08 Jan 2026 01:12:30 GMT

_Version update only_

## 4.1.121
Wed, 07 Jan 2026 01:12:25 GMT

_Version update only_

## 4.1.120
Mon, 05 Jan 2026 16:12:49 GMT

_Version update only_

## 4.1.119
Sat, 06 Dec 2025 01:12:28 GMT

_Version update only_

## 4.1.118
Fri, 21 Nov 2025 16:13:56 GMT

_Version update only_

## 4.1.117
Wed, 12 Nov 2025 01:12:56 GMT

_Version update only_

## 4.1.116
Tue, 04 Nov 2025 08:15:15 GMT

_Version update only_

## 4.1.115
Fri, 24 Oct 2025 00:13:38 GMT

_Version update only_

## 4.1.114
Wed, 22 Oct 2025 00:57:54 GMT

_Version update only_

## 4.1.113
Wed, 08 Oct 2025 00:13:29 GMT

_Version update only_

## 4.1.112
Fri, 03 Oct 2025 20:10:00 GMT

_Version update only_

## 4.1.111
Tue, 30 Sep 2025 23:57:45 GMT

_Version update only_

## 4.1.110
Tue, 30 Sep 2025 20:33:51 GMT

_Version update only_

## 4.1.109
Fri, 12 Sep 2025 15:13:07 GMT

_Version update only_

## 4.1.108
Thu, 11 Sep 2025 00:22:31 GMT

_Version update only_

## 4.1.107
Tue, 19 Aug 2025 20:45:02 GMT

_Version update only_

## 4.1.106
Fri, 01 Aug 2025 00:12:49 GMT

_Version update only_

## 4.1.105
Wed, 23 Jul 2025 20:55:57 GMT

_Version update only_

## 4.1.104
Sat, 21 Jun 2025 00:13:15 GMT

_Version update only_

## 4.1.103
Tue, 13 May 2025 02:09:20 GMT

_Version update only_

## 4.1.102
Thu, 01 May 2025 15:11:33 GMT

_Version update only_

## 4.1.101
Thu, 01 May 2025 00:11:12 GMT

_Version update only_

## 4.1.100
Fri, 25 Apr 2025 00:11:32 GMT

_Version update only_

## 4.1.99
Mon, 21 Apr 2025 22:24:25 GMT

_Version update only_

## 4.1.98
Thu, 17 Apr 2025 00:11:21 GMT

_Version update only_

## 4.1.97
Tue, 15 Apr 2025 15:11:58 GMT

_Version update only_

## 4.1.96
Wed, 09 Apr 2025 00:11:03 GMT

_Version update only_

## 4.1.95
Fri, 04 Apr 2025 18:34:35 GMT

_Version update only_

## 4.1.94
Tue, 25 Mar 2025 15:11:16 GMT

_Version update only_

## 4.1.93
Wed, 12 Mar 2025 22:41:36 GMT

_Version update only_

## 4.1.92
Wed, 12 Mar 2025 00:11:32 GMT

_Version update only_

## 4.1.91
Tue, 11 Mar 2025 02:12:34 GMT

_Version update only_

## 4.1.90
Tue, 11 Mar 2025 00:11:25 GMT

_Version update only_

## 4.1.89
Sat, 01 Mar 2025 05:00:09 GMT

_Version update only_

## 4.1.88
Thu, 27 Feb 2025 01:10:39 GMT

_Version update only_

## 4.1.87
Wed, 26 Feb 2025 16:11:12 GMT

_Version update only_

## 4.1.86
Sat, 22 Feb 2025 01:11:12 GMT

_Version update only_

## 4.1.85
Wed, 19 Feb 2025 18:53:48 GMT

_Version update only_

## 4.1.84
Wed, 12 Feb 2025 01:10:52 GMT

_Version update only_

## 4.1.83
Thu, 30 Jan 2025 16:10:36 GMT

_Version update only_

## 4.1.82
Thu, 30 Jan 2025 01:11:42 GMT

_Version update only_

## 4.1.81
Thu, 09 Jan 2025 01:10:10 GMT

_Version update only_

## 4.1.80
Tue, 07 Jan 2025 22:17:32 GMT

_Version update only_

## 4.1.79
Sat, 14 Dec 2024 01:11:07 GMT

_Version update only_

## 4.1.78
Mon, 09 Dec 2024 20:31:43 GMT

_Version update only_

## 4.1.77
Tue, 03 Dec 2024 16:11:08 GMT

_Version update only_

## 4.1.76
Sat, 23 Nov 2024 01:18:55 GMT

_Version update only_

## 4.1.75
Fri, 22 Nov 2024 01:10:43 GMT

_Version update only_

## 4.1.74
Thu, 24 Oct 2024 00:15:48 GMT

_Version update only_

## 4.1.73
Mon, 21 Oct 2024 18:50:10 GMT

_Version update only_

## 4.1.72
Thu, 17 Oct 2024 08:35:06 GMT

_Version update only_

## 4.1.71
Tue, 15 Oct 2024 00:12:32 GMT

_Version update only_

## 4.1.70
Wed, 02 Oct 2024 00:11:19 GMT

_Version update only_

## 4.1.69
Tue, 01 Oct 2024 00:11:28 GMT

_Version update only_

## 4.1.68
Mon, 30 Sep 2024 15:12:19 GMT

_Version update only_

## 4.1.67
Fri, 13 Sep 2024 00:11:43 GMT

_Version update only_

## 4.1.66
Tue, 10 Sep 2024 20:08:11 GMT

_Version update only_

## 4.1.65
Wed, 21 Aug 2024 05:43:04 GMT

_Version update only_

## 4.1.64
Mon, 12 Aug 2024 22:16:04 GMT

_Version update only_

## 4.1.63
Fri, 02 Aug 2024 17:26:42 GMT

_Version update only_

## 4.1.62
Sat, 27 Jul 2024 00:10:27 GMT

### Patches

- Include CHANGELOG.md in published releases again

## 4.1.61
Wed, 24 Jul 2024 00:12:15 GMT

_Version update only_

## 4.1.60
Wed, 17 Jul 2024 06:55:10 GMT

_Version update only_

## 4.1.59
Wed, 17 Jul 2024 00:11:19 GMT

_Version update only_

## 4.1.58
Tue, 16 Jul 2024 00:36:22 GMT

_Version update only_

## 4.1.57
Thu, 27 Jun 2024 21:01:36 GMT

_Version update only_

## 4.1.56
Mon, 03 Jun 2024 23:43:15 GMT

_Version update only_

## 4.1.55
Thu, 30 May 2024 00:13:05 GMT

_Version update only_

## 4.1.54
Wed, 29 May 2024 02:03:51 GMT

_Version update only_

## 4.1.53
Wed, 29 May 2024 00:10:52 GMT

_Version update only_

## 4.1.52
Tue, 28 May 2024 15:10:09 GMT

_Version update only_

## 4.1.51
Tue, 28 May 2024 00:09:47 GMT

_Version update only_

## 4.1.50
Sat, 25 May 2024 04:54:08 GMT

_Version update only_

## 4.1.49
Fri, 24 May 2024 00:15:09 GMT

_Version update only_

## 4.1.48
Thu, 23 May 2024 02:26:56 GMT

_Version update only_

## 4.1.47
Thu, 16 May 2024 15:10:22 GMT

_Version update only_

## 4.1.46
Wed, 15 May 2024 23:42:58 GMT

_Version update only_

## 4.1.45
Wed, 15 May 2024 06:04:17 GMT

_Version update only_

## 4.1.44
Fri, 10 May 2024 05:33:34 GMT

_Version update only_

## 4.1.43
Wed, 08 May 2024 22:23:51 GMT

_Version update only_

## 4.1.42
Mon, 06 May 2024 15:11:05 GMT

_Version update only_

## 4.1.41
Wed, 10 Apr 2024 15:10:09 GMT

_Version update only_

## 4.1.40
Tue, 19 Mar 2024 15:10:18 GMT

_Version update only_

## 4.1.39
Fri, 15 Mar 2024 00:12:40 GMT

_Version update only_

## 4.1.38
Tue, 05 Mar 2024 01:19:24 GMT

_Version update only_

## 4.1.37
Sun, 03 Mar 2024 20:58:13 GMT

_Version update only_

## 4.1.36
Sat, 02 Mar 2024 02:22:24 GMT

_Version update only_

## 4.1.35
Fri, 01 Mar 2024 01:10:09 GMT

_Version update only_

## 4.1.34
Thu, 29 Feb 2024 07:11:46 GMT

_Version update only_

## 4.1.33
Wed, 28 Feb 2024 16:09:28 GMT

_Version update only_

## 4.1.32
Sat, 24 Feb 2024 23:02:51 GMT

_Version update only_

## 4.1.31
Thu, 22 Feb 2024 01:36:09 GMT

_Version update only_

## 4.1.30
Wed, 21 Feb 2024 21:45:28 GMT

_Version update only_

## 4.1.29
Wed, 21 Feb 2024 08:55:47 GMT

_Version update only_

## 4.1.28
Tue, 20 Feb 2024 21:45:10 GMT

_Version update only_

## 4.1.27
Tue, 20 Feb 2024 16:10:53 GMT

_Version update only_

## 4.1.26
Mon, 19 Feb 2024 21:54:27 GMT

_Version update only_

## 4.1.25
Sat, 17 Feb 2024 06:24:35 GMT

### Patches

- Fix broken link to API documentation

## 4.1.24
Thu, 08 Feb 2024 01:09:22 GMT

_Version update only_

## 4.1.23
Wed, 07 Feb 2024 01:11:18 GMT

_Version update only_

## 4.1.22
Mon, 05 Feb 2024 23:46:52 GMT

_Version update only_

## 4.1.21
Thu, 25 Jan 2024 01:09:30 GMT

_Version update only_

## 4.1.20
Tue, 23 Jan 2024 20:12:58 GMT

_Version update only_

## 4.1.19
Tue, 23 Jan 2024 16:15:06 GMT

_Version update only_

## 4.1.18
Tue, 16 Jan 2024 18:30:11 GMT

_Version update only_

## 4.1.17
Wed, 03 Jan 2024 00:31:18 GMT

_Version update only_

## 4.1.16
Wed, 20 Dec 2023 01:09:46 GMT

_Version update only_

## 4.1.15
Thu, 07 Dec 2023 03:44:13 GMT

_Version update only_

## 4.1.14
Tue, 05 Dec 2023 01:10:16 GMT

_Version update only_

## 4.1.13
Fri, 10 Nov 2023 18:02:04 GMT

_Version update only_

## 4.1.12
Wed, 01 Nov 2023 23:11:35 GMT

### Patches

- Fix line endings in published package.

## 4.1.11
Mon, 30 Oct 2023 23:36:38 GMT

_Version update only_

## 4.1.10
Sun, 01 Oct 2023 02:56:30 GMT

_Version update only_

## 4.1.9
Sat, 30 Sep 2023 00:20:51 GMT

_Version update only_

## 4.1.8
Thu, 28 Sep 2023 20:53:17 GMT

_Version update only_

## 4.1.7
Wed, 27 Sep 2023 00:21:39 GMT

_Version update only_

## 4.1.6
Tue, 26 Sep 2023 21:02:30 GMT

_Version update only_

## 4.1.5
Tue, 26 Sep 2023 09:30:33 GMT

### Patches

- Update type-only imports to include the type modifier.

## 4.1.4
Mon, 25 Sep 2023 23:38:28 GMT

_Version update only_

## 4.1.3
Fri, 22 Sep 2023 00:05:50 GMT

_Version update only_

## 4.1.2
Tue, 19 Sep 2023 15:21:52 GMT

_Version update only_

## 4.1.1
Tue, 19 Sep 2023 00:36:30 GMT

_Version update only_

## 4.1.0
Fri, 15 Sep 2023 00:36:58 GMT

### Minor changes

- Update @types/node from 14 to 18

## 4.0.263
Thu, 24 Aug 2023 15:20:46 GMT

_Version update only_

## 4.0.262
Tue, 08 Aug 2023 07:10:40 GMT

_Version update only_

## 4.0.261
Mon, 31 Jul 2023 15:19:06 GMT

_Version update only_

## 4.0.260
Sat, 29 Jul 2023 00:22:51 GMT

_Version update only_

## 4.0.259
Thu, 20 Jul 2023 20:47:29 GMT

_Version update only_

## 4.0.258
Wed, 19 Jul 2023 00:20:32 GMT

_Version update only_

## 4.0.257
Fri, 14 Jul 2023 15:20:46 GMT

_Version update only_

## 4.0.256
Thu, 13 Jul 2023 00:22:37 GMT

_Version update only_

## 4.0.255
Wed, 12 Jul 2023 15:20:40 GMT

_Version update only_

## 4.0.254
Wed, 12 Jul 2023 00:23:30 GMT

_Version update only_

## 4.0.253
Fri, 07 Jul 2023 00:19:33 GMT

_Version update only_

## 4.0.252
Thu, 06 Jul 2023 00:16:20 GMT

_Version update only_

## 4.0.251
Tue, 04 Jul 2023 00:18:47 GMT

_Version update only_

## 4.0.250
Mon, 19 Jun 2023 22:40:21 GMT

_Version update only_

## 4.0.249
Thu, 15 Jun 2023 00:21:02 GMT

_Version update only_

## 4.0.248
Wed, 14 Jun 2023 00:19:42 GMT

_Version update only_

## 4.0.247
Tue, 13 Jun 2023 15:17:21 GMT

_Version update only_

## 4.0.246
Tue, 13 Jun 2023 01:49:02 GMT

_Version update only_

## 4.0.245
Fri, 09 Jun 2023 18:05:35 GMT

_Version update only_

## 4.0.244
Fri, 09 Jun 2023 15:23:15 GMT

_Version update only_

## 4.0.243
Fri, 09 Jun 2023 00:19:49 GMT

_Version update only_

## 4.0.242
Thu, 08 Jun 2023 15:21:17 GMT

_Version update only_

## 4.0.241
Thu, 08 Jun 2023 00:20:03 GMT

_Version update only_

## 4.0.240
Wed, 07 Jun 2023 22:45:17 GMT

_Version update only_

## 4.0.239
Tue, 06 Jun 2023 02:52:51 GMT

_Version update only_

## 4.0.238
Mon, 05 Jun 2023 21:45:21 GMT

_Version update only_

## 4.0.237
Fri, 02 Jun 2023 02:01:13 GMT

_Version update only_

## 4.0.236
Mon, 29 May 2023 15:21:15 GMT

_Version update only_

## 4.0.235
Mon, 22 May 2023 06:34:33 GMT

_Version update only_

## 4.0.234
Fri, 12 May 2023 00:23:05 GMT

_Version update only_

## 4.0.233
Thu, 04 May 2023 00:20:29 GMT

_Version update only_

## 4.0.232
Mon, 01 May 2023 15:23:20 GMT

_Version update only_

## 4.0.231
Sat, 29 Apr 2023 00:23:03 GMT

_Version update only_

## 4.0.230
Thu, 27 Apr 2023 17:18:43 GMT

_Version update only_

## 4.0.229
Tue, 04 Apr 2023 22:36:28 GMT

_Version update only_

## 4.0.228
Sat, 18 Mar 2023 00:20:56 GMT

_Version update only_

## 4.0.227
Fri, 10 Feb 2023 01:18:51 GMT

_Version update only_

## 4.0.226
Sun, 05 Feb 2023 03:02:02 GMT

_Version update only_

## 4.0.225
Wed, 01 Feb 2023 02:16:34 GMT

_Version update only_

## 4.0.224
Mon, 30 Jan 2023 16:22:31 GMT

_Version update only_

## 4.0.223
Mon, 30 Jan 2023 00:55:44 GMT

_Version update only_

## 4.0.222
Thu, 26 Jan 2023 02:55:10 GMT

_Version update only_

## 4.0.221
Wed, 25 Jan 2023 07:26:55 GMT

_Version update only_

## 4.0.220
Wed, 18 Jan 2023 22:44:12 GMT

_Version update only_

## 4.0.219
Tue, 20 Dec 2022 01:18:22 GMT

_Version update only_

## 4.0.218
Fri, 09 Dec 2022 16:18:28 GMT

_Version update only_

## 4.0.217
Mon, 05 Dec 2022 16:16:09 GMT

_Version update only_

## 4.0.216
Tue, 29 Nov 2022 01:16:50 GMT

_Version update only_

## 4.0.215
Tue, 08 Nov 2022 01:20:56 GMT

_Version update only_

## 4.0.214
Wed, 26 Oct 2022 00:16:16 GMT

_Version update only_

## 4.0.213
Mon, 17 Oct 2022 22:14:21 GMT

_Version update only_

## 4.0.212
Mon, 17 Oct 2022 15:16:00 GMT

_Version update only_

## 4.0.211
Fri, 14 Oct 2022 15:26:32 GMT

_Version update only_

## 4.0.210
Thu, 13 Oct 2022 00:20:15 GMT

_Version update only_

## 4.0.209
Tue, 11 Oct 2022 23:49:12 GMT

_Version update only_

## 4.0.208
Mon, 10 Oct 2022 15:23:44 GMT

_Version update only_

## 4.0.207
Thu, 29 Sep 2022 07:13:06 GMT

_Version update only_

## 4.0.206
Tue, 27 Sep 2022 22:17:20 GMT

_Version update only_

## 4.0.205
Wed, 21 Sep 2022 20:21:10 GMT

_Version update only_

## 4.0.204
Thu, 15 Sep 2022 00:18:52 GMT

_Version update only_

## 4.0.203
Tue, 13 Sep 2022 00:16:55 GMT

_Version update only_

## 4.0.202
Mon, 12 Sep 2022 22:27:48 GMT

_Version update only_

## 4.0.201
Fri, 02 Sep 2022 17:48:43 GMT

_Version update only_

## 4.0.200
Wed, 31 Aug 2022 01:45:06 GMT

_Version update only_

## 4.0.199
Wed, 31 Aug 2022 00:42:46 GMT

_Version update only_

## 4.0.198
Wed, 24 Aug 2022 03:01:22 GMT

_Version update only_

## 4.0.197
Wed, 24 Aug 2022 00:14:38 GMT

_Version update only_

## 4.0.196
Fri, 19 Aug 2022 00:17:20 GMT

_Version update only_

## 4.0.195
Wed, 10 Aug 2022 09:52:12 GMT

_Version update only_

## 4.0.194
Wed, 10 Aug 2022 08:12:16 GMT

_Version update only_

## 4.0.193
Wed, 03 Aug 2022 18:40:35 GMT

_Version update only_

## 4.0.192
Mon, 01 Aug 2022 02:45:32 GMT

_Version update only_

## 4.0.191
Thu, 21 Jul 2022 23:30:28 GMT

_Version update only_

## 4.0.190
Thu, 21 Jul 2022 00:16:14 GMT

_Version update only_

## 4.0.189
Wed, 13 Jul 2022 21:31:13 GMT

_Version update only_

## 4.0.188
Fri, 08 Jul 2022 15:17:47 GMT

_Version update only_

## 4.0.187
Mon, 04 Jul 2022 15:15:13 GMT

_Version update only_

## 4.0.186
Thu, 30 Jun 2022 04:48:54 GMT

_Version update only_

## 4.0.185
Tue, 28 Jun 2022 22:47:14 GMT

_Version update only_

## 4.0.184
Tue, 28 Jun 2022 00:23:32 GMT

_Version update only_

## 4.0.183
Mon, 27 Jun 2022 18:43:09 GMT

_Version update only_

## 4.0.182
Sat, 25 Jun 2022 21:00:40 GMT

_Version update only_

## 4.0.181
Sat, 25 Jun 2022 01:54:29 GMT

_Version update only_

## 4.0.180
Fri, 24 Jun 2022 07:16:47 GMT

_Version update only_

## 4.0.179
Thu, 23 Jun 2022 22:14:25 GMT

_Version update only_

## 4.0.178
Fri, 17 Jun 2022 09:17:54 GMT

_Version update only_

## 4.0.177
Fri, 17 Jun 2022 00:16:18 GMT

_Version update only_

## 4.0.176
Tue, 07 Jun 2022 09:37:05 GMT

_Version update only_

## 4.0.175
Wed, 25 May 2022 22:25:08 GMT

_Version update only_

## 4.0.174
Thu, 19 May 2022 15:13:21 GMT

_Version update only_

## 4.0.173
Sat, 14 May 2022 03:01:27 GMT

_Version update only_

## 4.0.172
Tue, 10 May 2022 01:20:43 GMT

_Version update only_

## 4.0.171
Wed, 04 May 2022 23:29:13 GMT

_Version update only_

## 4.0.170
Tue, 26 Apr 2022 00:10:15 GMT

_Version update only_

## 4.0.169
Sat, 23 Apr 2022 02:13:07 GMT

_Version update only_

## 4.0.168
Fri, 15 Apr 2022 00:12:36 GMT

_Version update only_

## 4.0.167
Wed, 13 Apr 2022 15:12:41 GMT

_Version update only_

## 4.0.166
Tue, 12 Apr 2022 23:29:34 GMT

_Version update only_

## 4.0.165
Tue, 12 Apr 2022 02:58:32 GMT

_Version update only_

## 4.0.164
Sat, 09 Apr 2022 19:07:48 GMT

_Version update only_

## 4.0.163
Sat, 09 Apr 2022 02:24:27 GMT

### Patches

- Rename the "master" branch to "main".

## 4.0.162
Fri, 08 Apr 2022 20:05:59 GMT

_Version update only_

## 4.0.161
Wed, 06 Apr 2022 22:35:23 GMT

_Version update only_

## 4.0.160
Thu, 31 Mar 2022 02:06:05 GMT

_Version update only_

## 4.0.159
Sat, 19 Mar 2022 08:05:38 GMT

_Version update only_

## 4.0.158
Tue, 15 Mar 2022 19:15:53 GMT

_Version update only_

## 4.0.157
Fri, 11 Feb 2022 10:30:26 GMT

_Version update only_

## 4.0.156
Tue, 25 Jan 2022 01:11:07 GMT

_Version update only_

## 4.0.155
Fri, 21 Jan 2022 01:10:41 GMT

_Version update only_

## 4.0.154
Thu, 20 Jan 2022 02:43:46 GMT

_Version update only_

## 4.0.153
Wed, 05 Jan 2022 16:07:47 GMT

_Version update only_

## 4.0.152
Mon, 27 Dec 2021 16:10:40 GMT

_Version update only_

## 4.0.151
Tue, 14 Dec 2021 19:27:52 GMT

_Version update only_

## 4.0.150
Thu, 09 Dec 2021 20:34:41 GMT

_Version update only_

## 4.0.149
Thu, 09 Dec 2021 00:21:54 GMT

_Version update only_

## 4.0.148
Wed, 08 Dec 2021 19:05:08 GMT

_Version update only_

## 4.0.147
Wed, 08 Dec 2021 16:14:05 GMT

_Version update only_

## 4.0.146
Mon, 06 Dec 2021 16:08:33 GMT

_Version update only_

## 4.0.145
Fri, 03 Dec 2021 03:05:22 GMT

_Version update only_

## 4.0.144
Tue, 30 Nov 2021 20:18:41 GMT

_Version update only_

## 4.0.143
Mon, 29 Nov 2021 07:26:16 GMT

_Version update only_

## 4.0.142
Sat, 06 Nov 2021 00:09:13 GMT

_Version update only_

## 4.0.141
Fri, 05 Nov 2021 15:09:18 GMT

_Version update only_

## 4.0.140
Thu, 28 Oct 2021 00:08:22 GMT

_Version update only_

## 4.0.139
Wed, 27 Oct 2021 00:08:15 GMT

### Patches

- Update the package.json repository field to include the directory property.

## 4.0.138
Wed, 13 Oct 2021 15:09:55 GMT

_Version update only_

## 4.0.137
Fri, 08 Oct 2021 09:35:07 GMT

_Version update only_

## 4.0.136
Fri, 08 Oct 2021 08:08:34 GMT

_Version update only_

## 4.0.135
Thu, 07 Oct 2021 23:43:12 GMT

_Version update only_

## 4.0.134
Thu, 07 Oct 2021 07:13:35 GMT

_Version update only_

## 4.0.133
Wed, 06 Oct 2021 15:08:26 GMT

_Version update only_

## 4.0.132
Wed, 06 Oct 2021 02:41:48 GMT

_Version update only_

## 4.0.131
Tue, 05 Oct 2021 15:08:38 GMT

_Version update only_

## 4.0.130
Mon, 04 Oct 2021 15:10:18 GMT

_Version update only_

## 4.0.129
Fri, 24 Sep 2021 00:09:29 GMT

_Version update only_

## 4.0.128
Thu, 23 Sep 2021 00:10:41 GMT

### Patches

- Upgrade the `@types/node` dependency to version to version 12.

## 4.0.127
Wed, 22 Sep 2021 03:27:12 GMT

_Version update only_

## 4.0.126
Wed, 22 Sep 2021 00:09:32 GMT

_Version update only_

## 4.0.125
Sat, 18 Sep 2021 03:05:57 GMT

_Version update only_

## 4.0.124
Tue, 14 Sep 2021 01:17:04 GMT

_Version update only_

## 4.0.123
Mon, 13 Sep 2021 15:07:06 GMT

_Version update only_

## 4.0.122
Fri, 10 Sep 2021 15:08:28 GMT

_Version update only_

## 4.0.121
Wed, 08 Sep 2021 19:06:22 GMT

_Version update only_

## 4.0.120
Wed, 08 Sep 2021 00:08:03 GMT

_Version update only_

## 4.0.119
Fri, 03 Sep 2021 00:09:10 GMT

_Version update only_

## 4.0.118
Tue, 31 Aug 2021 00:07:11 GMT

_Version update only_

## 4.0.117
Fri, 27 Aug 2021 00:07:25 GMT

_Version update only_

## 4.0.116
Fri, 20 Aug 2021 15:08:10 GMT

_Version update only_

## 4.0.115
Fri, 13 Aug 2021 00:09:14 GMT

_Version update only_

## 4.0.114
Thu, 12 Aug 2021 18:11:18 GMT

_Version update only_

## 4.0.113
Thu, 12 Aug 2021 01:28:38 GMT

_Version update only_

## 4.0.112
Wed, 11 Aug 2021 23:14:17 GMT

_Version update only_

## 4.0.111
Wed, 11 Aug 2021 00:07:21 GMT

_Version update only_

## 4.0.110
Sat, 31 Jul 2021 00:52:12 GMT

_Version update only_

## 4.0.109
Wed, 14 Jul 2021 15:06:29 GMT

_Version update only_

## 4.0.108
Tue, 13 Jul 2021 23:00:33 GMT

_Version update only_

## 4.0.107
Mon, 12 Jul 2021 23:08:26 GMT

_Version update only_

## 4.0.106
Thu, 08 Jul 2021 23:41:17 GMT

_Version update only_

## 4.0.105
Thu, 08 Jul 2021 06:00:48 GMT

_Version update only_

## 4.0.104
Thu, 01 Jul 2021 15:08:27 GMT

_Version update only_

## 4.0.103
Wed, 30 Jun 2021 19:16:19 GMT

_Version update only_

## 4.0.102
Wed, 30 Jun 2021 15:06:54 GMT

_Version update only_

## 4.0.101
Wed, 30 Jun 2021 01:37:17 GMT

_Version update only_

## 4.0.100
Fri, 25 Jun 2021 00:08:28 GMT

_Version update only_

## 4.0.99
Fri, 18 Jun 2021 06:23:05 GMT

_Version update only_

## 4.0.98
Fri, 18 Jun 2021 00:08:51 GMT

_Version update only_

## 4.0.97
Wed, 16 Jun 2021 18:53:52 GMT

_Version update only_

## 4.0.96
Wed, 16 Jun 2021 15:07:24 GMT

_Version update only_

## 4.0.95
Tue, 15 Jun 2021 20:38:35 GMT

_Version update only_

## 4.0.94
Fri, 11 Jun 2021 23:26:16 GMT

_Version update only_

## 4.0.93
Fri, 11 Jun 2021 00:34:02 GMT

_Version update only_

## 4.0.92
Thu, 10 Jun 2021 15:08:16 GMT

_Version update only_

## 4.0.91
Fri, 04 Jun 2021 19:59:53 GMT

_Version update only_

## 4.0.90
Fri, 04 Jun 2021 15:08:21 GMT

_Version update only_

## 4.0.89
Fri, 04 Jun 2021 00:08:34 GMT

_Version update only_

## 4.0.88
Tue, 01 Jun 2021 18:29:26 GMT

_Version update only_

## 4.0.87
Sat, 29 May 2021 01:05:06 GMT

_Version update only_

## 4.0.86
Fri, 28 May 2021 06:19:58 GMT

_Version update only_

## 4.0.85
Tue, 25 May 2021 00:12:21 GMT

_Version update only_

## 4.0.84
Wed, 19 May 2021 00:11:39 GMT

_Version update only_

## 4.0.83
Thu, 13 May 2021 01:52:47 GMT

_Version update only_

## 4.0.82
Tue, 11 May 2021 22:19:17 GMT

_Version update only_

## 4.0.81
Mon, 03 May 2021 15:10:29 GMT

_Version update only_

## 4.0.80
Thu, 29 Apr 2021 23:26:50 GMT

_Version update only_

## 4.0.79
Thu, 29 Apr 2021 01:07:29 GMT

_Version update only_

## 4.0.78
Fri, 23 Apr 2021 22:00:07 GMT

_Version update only_

## 4.0.77
Fri, 23 Apr 2021 15:11:21 GMT

_Version update only_

## 4.0.76
Wed, 21 Apr 2021 15:12:28 GMT

_Version update only_

## 4.0.75
Tue, 20 Apr 2021 04:59:51 GMT

_Version update only_

## 4.0.74
Thu, 15 Apr 2021 02:59:25 GMT

_Version update only_

## 4.0.73
Mon, 12 Apr 2021 15:10:29 GMT

_Version update only_

## 4.0.72
Thu, 08 Apr 2021 20:41:55 GMT

_Version update only_

## 4.0.71
Thu, 08 Apr 2021 06:05:32 GMT

_Version update only_

## 4.0.70
Thu, 08 Apr 2021 00:10:18 GMT

_Version update only_

## 4.0.69
Tue, 06 Apr 2021 15:14:22 GMT

_Version update only_

## 4.0.68
Wed, 31 Mar 2021 15:10:36 GMT

_Version update only_

## 4.0.67
Mon, 29 Mar 2021 05:02:07 GMT

_Version update only_

## 4.0.66
Fri, 19 Mar 2021 22:31:38 GMT

_Version update only_

## 4.0.65
Wed, 17 Mar 2021 05:04:38 GMT

_Version update only_

## 4.0.64
Fri, 12 Mar 2021 01:13:27 GMT

_Version update only_

## 4.0.63
Wed, 10 Mar 2021 06:23:29 GMT

_Version update only_

## 4.0.62
Wed, 10 Mar 2021 05:10:06 GMT

_Version update only_

## 4.0.61
Thu, 04 Mar 2021 01:11:31 GMT

_Version update only_

## 4.0.60
Tue, 02 Mar 2021 23:25:05 GMT

_Version update only_

## 4.0.59
Fri, 05 Feb 2021 16:10:42 GMT

_Version update only_

## 4.0.58
Fri, 22 Jan 2021 05:39:22 GMT

_Version update only_

## 4.0.57
Thu, 21 Jan 2021 04:19:01 GMT

_Version update only_

## 4.0.56
Wed, 13 Jan 2021 01:11:06 GMT

_Version update only_

## 4.0.55
Fri, 08 Jan 2021 07:28:50 GMT

_Version update only_

## 4.0.54
Wed, 06 Jan 2021 16:10:43 GMT

_Version update only_

## 4.0.53
Mon, 14 Dec 2020 16:12:21 GMT

_Version update only_

## 4.0.52
Thu, 10 Dec 2020 23:25:50 GMT

_Version update only_

## 4.0.51
Sat, 05 Dec 2020 01:11:23 GMT

_Version update only_

## 4.0.50
Tue, 01 Dec 2020 01:10:38 GMT

_Version update only_

## 4.0.49
Mon, 30 Nov 2020 16:11:50 GMT

_Version update only_

## 4.0.48
Wed, 18 Nov 2020 08:19:54 GMT

_Version update only_

## 4.0.47
Wed, 18 Nov 2020 06:21:58 GMT

_Version update only_

## 4.0.46
Tue, 17 Nov 2020 01:17:38 GMT

_Version update only_

## 4.0.45
Mon, 16 Nov 2020 01:57:58 GMT

_Version update only_

## 4.0.44
Fri, 13 Nov 2020 01:11:01 GMT

_Version update only_

## 4.0.43
Thu, 12 Nov 2020 01:11:10 GMT

_Version update only_

## 4.0.42
Wed, 11 Nov 2020 01:08:58 GMT

_Version update only_

## 4.0.41
Tue, 10 Nov 2020 23:13:12 GMT

_Version update only_

## 4.0.40
Tue, 10 Nov 2020 16:11:42 GMT

_Version update only_

## 4.0.39
Sun, 08 Nov 2020 22:52:49 GMT

_Version update only_

## 4.0.38
Fri, 06 Nov 2020 16:09:30 GMT

_Version update only_

## 4.0.37
Tue, 03 Nov 2020 01:11:19 GMT

_Version update only_

## 4.0.36
Mon, 02 Nov 2020 16:12:05 GMT

_Version update only_

## 4.0.35
Fri, 30 Oct 2020 06:38:39 GMT

_Version update only_

## 4.0.34
Fri, 30 Oct 2020 00:10:14 GMT

_Version update only_

## 4.0.33
Thu, 29 Oct 2020 06:14:19 GMT

_Version update only_

## 4.0.32
Thu, 29 Oct 2020 00:11:33 GMT

_Version update only_

## 4.0.31
Wed, 28 Oct 2020 01:18:03 GMT

_Version update only_

## 4.0.30
Tue, 27 Oct 2020 15:10:14 GMT

_Version update only_

## 4.0.29
Sat, 24 Oct 2020 00:11:19 GMT

_Version update only_

## 4.0.28
Wed, 21 Oct 2020 05:09:44 GMT

_Version update only_

## 4.0.27
Wed, 21 Oct 2020 02:28:17 GMT

_Version update only_

## 4.0.26
Fri, 16 Oct 2020 23:32:58 GMT

_Version update only_

## 4.0.25
Thu, 15 Oct 2020 00:59:08 GMT

_Version update only_

## 4.0.24
Wed, 14 Oct 2020 23:30:14 GMT

_Version update only_

## 4.0.23
Tue, 13 Oct 2020 15:11:28 GMT

_Version update only_

## 4.0.22
Mon, 12 Oct 2020 15:11:16 GMT

_Version update only_

## 4.0.21
Fri, 09 Oct 2020 15:11:09 GMT

_Version update only_

## 4.0.20
Tue, 06 Oct 2020 00:24:06 GMT

_Version update only_

## 4.0.19
Mon, 05 Oct 2020 22:36:57 GMT

_Version update only_

## 4.0.18
Mon, 05 Oct 2020 15:10:43 GMT

_Version update only_

## 4.0.17
Fri, 02 Oct 2020 00:10:59 GMT

_Version update only_

## 4.0.16
Thu, 01 Oct 2020 20:27:16 GMT

_Version update only_

## 4.0.15
Thu, 01 Oct 2020 18:51:21 GMT

_Version update only_

## 4.0.14
Wed, 30 Sep 2020 18:39:17 GMT

_Version update only_

## 4.0.13
Wed, 30 Sep 2020 06:53:53 GMT

### Patches

- Update README.md

## 4.0.12
Tue, 22 Sep 2020 05:45:57 GMT

_Version update only_

## 4.0.11
Tue, 22 Sep 2020 01:45:31 GMT

_Version update only_

## 4.0.10
Tue, 22 Sep 2020 00:08:53 GMT

_Version update only_

## 4.0.9
Mon, 21 Sep 2020 17:49:26 GMT

### Patches

- Fix an issue where output was lagged because writers were not activated aggressively enough

## 4.0.8
Sat, 19 Sep 2020 04:37:27 GMT

_Version update only_

## 4.0.7
Sat, 19 Sep 2020 03:33:07 GMT

_Version update only_

## 4.0.6
Fri, 18 Sep 2020 22:57:24 GMT

_Version update only_

## 4.0.5
Fri, 18 Sep 2020 21:49:54 GMT

_Version update only_

## 4.0.4
Wed, 16 Sep 2020 05:30:26 GMT

_Version update only_

## 4.0.3
Tue, 15 Sep 2020 01:51:37 GMT

_Version update only_

## 4.0.2
Mon, 14 Sep 2020 15:09:49 GMT

_Version update only_

## 4.0.1
Sun, 13 Sep 2020 01:53:20 GMT

_Version update only_

## 4.0.0
Fri, 11 Sep 2020 02:13:35 GMT

### Breaking changes

- Big redesign based around the new "@rushstack/terminal" system

## 3.2.55
Wed, 09 Sep 2020 03:29:01 GMT

_Version update only_

## 3.2.54
Wed, 09 Sep 2020 00:38:48 GMT

_Version update only_

## 3.2.53
Mon, 07 Sep 2020 07:37:37 GMT

_Version update only_

## 3.2.52
Sat, 05 Sep 2020 18:56:35 GMT

_Version update only_

## 3.2.51
Fri, 04 Sep 2020 15:06:28 GMT

_Version update only_

## 3.2.50
Thu, 03 Sep 2020 15:09:59 GMT

_Version update only_

## 3.2.49
Wed, 02 Sep 2020 23:01:13 GMT

_Version update only_

## 3.2.48
Wed, 02 Sep 2020 15:10:17 GMT

_Version update only_

## 3.2.47
Thu, 27 Aug 2020 11:27:06 GMT

_Version update only_

## 3.2.46
Tue, 25 Aug 2020 00:10:12 GMT

_Version update only_

## 3.2.45
Mon, 24 Aug 2020 07:35:21 GMT

_Version update only_

## 3.2.44
Sat, 22 Aug 2020 05:55:43 GMT

_Version update only_

## 3.2.43
Fri, 21 Aug 2020 01:21:18 GMT

_Version update only_

## 3.2.42
Thu, 20 Aug 2020 18:41:47 GMT

_Version update only_

## 3.2.41
Thu, 20 Aug 2020 15:13:52 GMT

_Version update only_

## 3.2.40
Tue, 18 Aug 2020 23:59:42 GMT

_Version update only_

## 3.2.39
Tue, 18 Aug 2020 03:03:24 GMT

_Version update only_

## 3.2.38
Mon, 17 Aug 2020 05:31:53 GMT

_Version update only_

## 3.2.37
Mon, 17 Aug 2020 04:53:23 GMT

_Version update only_

## 3.2.36
Thu, 13 Aug 2020 09:26:40 GMT

_Version update only_

## 3.2.35
Thu, 13 Aug 2020 04:57:38 GMT

_Version update only_

## 3.2.34
Wed, 12 Aug 2020 00:10:05 GMT

### Patches

- Updated project to build with Heft

## 3.2.33
Wed, 05 Aug 2020 18:27:32 GMT

_Version update only_

## 3.2.32
Fri, 03 Jul 2020 15:09:04 GMT

_Version update only_

## 3.2.31
Fri, 03 Jul 2020 05:46:42 GMT

_Version update only_

## 3.2.30
Sat, 27 Jun 2020 00:09:38 GMT

_Version update only_

## 3.2.29
Fri, 26 Jun 2020 22:16:39 GMT

_Version update only_

## 3.2.28
Thu, 25 Jun 2020 06:43:35 GMT

_Version update only_

## 3.2.27
Wed, 24 Jun 2020 09:50:48 GMT

_Version update only_

## 3.2.26
Wed, 24 Jun 2020 09:04:28 GMT

_Version update only_

## 3.2.25
Mon, 15 Jun 2020 22:17:18 GMT

_Version update only_

## 3.2.24
Fri, 12 Jun 2020 09:19:21 GMT

_Version update only_

## 3.2.23
Wed, 10 Jun 2020 20:48:30 GMT

_Version update only_

## 3.2.22
Mon, 01 Jun 2020 08:34:17 GMT

_Version update only_

## 3.2.21
Sat, 30 May 2020 02:59:54 GMT

_Version update only_

## 3.2.20
Thu, 28 May 2020 05:59:02 GMT

_Version update only_

## 3.2.19
Wed, 27 May 2020 05:15:11 GMT

_Version update only_

## 3.2.18
Tue, 26 May 2020 23:00:25 GMT

_Version update only_

## 3.2.17
Fri, 22 May 2020 15:08:43 GMT

_Version update only_

## 3.2.16
Thu, 21 May 2020 23:09:44 GMT

_Version update only_

## 3.2.15
Thu, 21 May 2020 15:42:00 GMT

_Version update only_

## 3.2.14
Tue, 19 May 2020 15:08:20 GMT

_Version update only_

## 3.2.13
Fri, 15 May 2020 08:10:59 GMT

_Version update only_

## 3.2.12
Wed, 06 May 2020 08:23:45 GMT

_Version update only_

## 3.2.11
Sat, 02 May 2020 00:08:16 GMT

_Version update only_

## 3.2.10
Wed, 08 Apr 2020 04:07:33 GMT

_Version update only_

## 3.2.9
Fri, 03 Apr 2020 15:10:15 GMT

_Version update only_

## 3.2.8
Sun, 29 Mar 2020 00:04:12 GMT

_Version update only_

## 3.2.7
Sat, 28 Mar 2020 00:37:16 GMT

_Version update only_

## 3.2.6
Wed, 18 Mar 2020 15:07:47 GMT

_Version update only_

## 3.2.5
Tue, 17 Mar 2020 23:55:58 GMT

### Patches

- PACKAGE NAME CHANGE: The NPM scope was changed from `@microsoft/stream-collator` to `@rushstack/stream-collator`

## 3.2.4
Tue, 28 Jan 2020 02:23:44 GMT

_Version update only_

## 3.2.3
Fri, 24 Jan 2020 00:27:39 GMT

_Version update only_

## 3.2.2
Thu, 23 Jan 2020 01:07:56 GMT

_Version update only_

## 3.2.1
Tue, 21 Jan 2020 21:56:14 GMT

_Version update only_

## 3.2.0
Sun, 19 Jan 2020 02:26:52 GMT

### Minor changes

- Upgrade Node typings to Node 10

## 3.1.23
Fri, 17 Jan 2020 01:08:23 GMT

_Version update only_

## 3.1.22
Tue, 14 Jan 2020 01:34:16 GMT

_Version update only_

## 3.1.21
Sat, 11 Jan 2020 05:18:24 GMT

_Version update only_

## 3.1.20
Thu, 09 Jan 2020 06:44:13 GMT

_Version update only_

## 3.1.19
Wed, 08 Jan 2020 00:11:31 GMT

_Version update only_

## 3.1.18
Wed, 04 Dec 2019 23:17:55 GMT

_Version update only_

## 3.1.17
Tue, 03 Dec 2019 03:17:44 GMT

_Version update only_

## 3.1.16
Sun, 24 Nov 2019 00:54:04 GMT

_Version update only_

## 3.1.15
Wed, 20 Nov 2019 06:14:28 GMT

_Version update only_

## 3.1.14
Fri, 15 Nov 2019 04:50:50 GMT

_Version update only_

## 3.1.13
Mon, 11 Nov 2019 16:07:56 GMT

_Version update only_

## 3.1.12
Wed, 06 Nov 2019 22:44:18 GMT

_Version update only_

## 3.1.11
Tue, 05 Nov 2019 06:49:29 GMT

_Version update only_

## 3.1.10
Tue, 05 Nov 2019 01:08:39 GMT

_Version update only_

## 3.1.9
Fri, 25 Oct 2019 15:08:55 GMT

_Version update only_

## 3.1.8
Tue, 22 Oct 2019 06:24:44 GMT

_Version update only_

## 3.1.7
Mon, 21 Oct 2019 05:22:43 GMT

_Version update only_

## 3.1.6
Fri, 18 Oct 2019 15:15:01 GMT

_Version update only_

## 3.1.5
Sun, 06 Oct 2019 00:27:40 GMT

_Version update only_

## 3.1.4
Fri, 04 Oct 2019 00:15:22 GMT

_Version update only_

## 3.1.3
Sun, 29 Sep 2019 23:56:29 GMT

### Patches

- Update repository URL

## 3.1.2
Wed, 25 Sep 2019 15:15:31 GMT

_Version update only_

## 3.1.1
Tue, 24 Sep 2019 02:58:49 GMT

_Version update only_

## 3.1.0
Mon, 23 Sep 2019 15:14:55 GMT

### Minor changes

- Remove unnecessary dependency on @types/node

## 3.0.92
Fri, 20 Sep 2019 21:27:22 GMT

_Version update only_

## 3.0.91
Wed, 11 Sep 2019 19:56:23 GMT

_Version update only_

## 3.0.90
Tue, 10 Sep 2019 22:32:23 GMT

### Patches

- Update documentation

## 3.0.89
Tue, 10 Sep 2019 20:38:33 GMT

_Version update only_

## 3.0.88
Wed, 04 Sep 2019 18:28:06 GMT

_Version update only_

## 3.0.87
Wed, 04 Sep 2019 15:15:37 GMT

_Version update only_

## 3.0.86
Fri, 30 Aug 2019 00:14:32 GMT

_Version update only_

## 3.0.85
Mon, 12 Aug 2019 15:15:14 GMT

_Version update only_

## 3.0.84
Thu, 08 Aug 2019 15:14:17 GMT

_Version update only_

## 3.0.83
Thu, 08 Aug 2019 00:49:06 GMT

_Version update only_

## 3.0.82
Mon, 05 Aug 2019 22:04:32 GMT

_Version update only_

## 3.0.81
Tue, 23 Jul 2019 19:14:38 GMT

_Version update only_

## 3.0.80
Tue, 23 Jul 2019 01:13:01 GMT

_Version update only_

## 3.0.79
Mon, 22 Jul 2019 19:13:10 GMT

_Version update only_

## 3.0.78
Fri, 12 Jul 2019 19:12:46 GMT

_Version update only_

## 3.0.77
Thu, 11 Jul 2019 19:13:08 GMT

_Version update only_

## 3.0.76
Tue, 09 Jul 2019 19:13:24 GMT

_Version update only_

## 3.0.75
Mon, 08 Jul 2019 19:12:19 GMT

_Version update only_

## 3.0.74
Sat, 29 Jun 2019 02:30:10 GMT

_Version update only_

## 3.0.73
Wed, 12 Jun 2019 19:12:33 GMT

_Version update only_

## 3.0.72
Tue, 11 Jun 2019 00:48:06 GMT

_Version update only_

## 3.0.71
Thu, 06 Jun 2019 22:33:36 GMT

_Version update only_

## 3.0.70
Wed, 05 Jun 2019 19:12:34 GMT

_Version update only_

## 3.0.69
Tue, 04 Jun 2019 05:51:54 GMT

_Version update only_

## 3.0.68
Mon, 27 May 2019 04:13:44 GMT

_Version update only_

## 3.0.67
Mon, 13 May 2019 02:08:35 GMT

_Version update only_

## 3.0.66
Mon, 06 May 2019 20:46:22 GMT

_Version update only_

## 3.0.65
Mon, 06 May 2019 19:34:54 GMT

_Version update only_

## 3.0.64
Mon, 06 May 2019 19:11:16 GMT

_Version update only_

## 3.0.63
Tue, 30 Apr 2019 23:08:02 GMT

_Version update only_

## 3.0.62
Tue, 16 Apr 2019 11:01:37 GMT

_Version update only_

## 3.0.61
Fri, 12 Apr 2019 06:13:17 GMT

_Version update only_

## 3.0.60
Thu, 11 Apr 2019 07:14:01 GMT

_Version update only_

## 3.0.59
Tue, 09 Apr 2019 05:31:01 GMT

_Version update only_

## 3.0.58
Mon, 08 Apr 2019 19:12:53 GMT

_Version update only_

## 3.0.57
Sat, 06 Apr 2019 02:05:51 GMT

_Version update only_

## 3.0.56
Fri, 05 Apr 2019 04:16:17 GMT

_Version update only_

## 3.0.55
Wed, 03 Apr 2019 02:58:33 GMT

_Version update only_

## 3.0.54
Tue, 02 Apr 2019 01:12:02 GMT

_Version update only_

## 3.0.53
Sat, 30 Mar 2019 22:27:16 GMT

_Version update only_

## 3.0.52
Thu, 28 Mar 2019 19:14:27 GMT

_Version update only_

## 3.0.51
Tue, 26 Mar 2019 20:54:19 GMT

_Version update only_

## 3.0.50
Sat, 23 Mar 2019 03:48:31 GMT

_Version update only_

## 3.0.49
Thu, 21 Mar 2019 04:59:11 GMT

_Version update only_

## 3.0.48
Thu, 21 Mar 2019 01:15:33 GMT

_Version update only_

## 3.0.47
Wed, 20 Mar 2019 19:14:49 GMT

_Version update only_

## 3.0.46
Mon, 18 Mar 2019 04:28:43 GMT

_Version update only_

## 3.0.45
Fri, 15 Mar 2019 19:13:25 GMT

_Version update only_

## 3.0.44
Wed, 13 Mar 2019 19:13:14 GMT

_Version update only_

## 3.0.43
Wed, 13 Mar 2019 01:14:05 GMT

_Version update only_

## 3.0.42
Mon, 11 Mar 2019 16:13:36 GMT

_Version update only_

## 3.0.41
Tue, 05 Mar 2019 17:13:11 GMT

_Version update only_

## 3.0.40
Mon, 04 Mar 2019 17:13:20 GMT

_Version update only_

## 3.0.39
Wed, 27 Feb 2019 22:13:58 GMT

_Version update only_

## 3.0.38
Wed, 27 Feb 2019 17:13:17 GMT

_Version update only_

## 3.0.37
Mon, 18 Feb 2019 17:13:23 GMT

_Version update only_

## 3.0.36
Tue, 12 Feb 2019 17:13:12 GMT

_Version update only_

## 3.0.35
Mon, 11 Feb 2019 10:32:37 GMT

_Version update only_

## 3.0.34
Mon, 11 Feb 2019 03:31:55 GMT

_Version update only_

## 3.0.33
Wed, 30 Jan 2019 20:49:12 GMT

_Version update only_

## 3.0.32
Sat, 19 Jan 2019 03:47:47 GMT

_Version update only_

## 3.0.31
Tue, 15 Jan 2019 17:04:09 GMT

_Version update only_

## 3.0.30
Thu, 10 Jan 2019 01:57:53 GMT

_Version update only_

## 3.0.29
Mon, 07 Jan 2019 17:04:07 GMT

_Version update only_

## 3.0.28
Wed, 19 Dec 2018 05:57:33 GMT

_Version update only_

## 3.0.27
Thu, 13 Dec 2018 02:58:11 GMT

_Version update only_

## 3.0.26
Wed, 12 Dec 2018 17:04:19 GMT

_Version update only_

## 3.0.25
Sat, 08 Dec 2018 06:35:36 GMT

_Version update only_

## 3.0.24
Fri, 07 Dec 2018 17:04:56 GMT

### Patches

- Updated to use the new InternalError class for reporting software defects

## 3.0.23
Fri, 30 Nov 2018 23:34:58 GMT

_Version update only_

## 3.0.22
Thu, 29 Nov 2018 07:02:09 GMT

_Version update only_

## 3.0.21
Thu, 29 Nov 2018 00:35:39 GMT

_Version update only_

## 3.0.20
Wed, 28 Nov 2018 19:29:54 GMT

_Version update only_

## 3.0.19
Wed, 28 Nov 2018 02:17:11 GMT

_Version update only_

## 3.0.18
Fri, 16 Nov 2018 21:37:10 GMT

_Version update only_

## 3.0.17
Fri, 16 Nov 2018 00:59:00 GMT

_Version update only_

## 3.0.16
Fri, 09 Nov 2018 23:07:39 GMT

_Version update only_

## 3.0.15
Wed, 07 Nov 2018 21:04:35 GMT

_Version update only_

## 3.0.14
Wed, 07 Nov 2018 17:03:03 GMT

_Version update only_

## 3.0.13
Mon, 05 Nov 2018 17:04:24 GMT

_Version update only_

## 3.0.12
Thu, 01 Nov 2018 21:33:52 GMT

_Version update only_

## 3.0.11
Thu, 01 Nov 2018 19:32:52 GMT

_Version update only_

## 3.0.10
Wed, 31 Oct 2018 21:17:50 GMT

_Version update only_

## 3.0.9
Wed, 31 Oct 2018 17:00:55 GMT

_Version update only_

## 3.0.8
Sat, 27 Oct 2018 03:45:51 GMT

_Version update only_

## 3.0.7
Sat, 27 Oct 2018 02:17:18 GMT

_Version update only_

## 3.0.6
Sat, 27 Oct 2018 00:26:56 GMT

_Version update only_

## 3.0.5
Thu, 25 Oct 2018 23:20:40 GMT

_Version update only_

## 3.0.4
Thu, 25 Oct 2018 08:56:03 GMT

_Version update only_

## 3.0.3
Wed, 24 Oct 2018 16:03:10 GMT

_Version update only_

## 3.0.2
Thu, 18 Oct 2018 05:30:14 GMT

_Version update only_

## 3.0.1
Thu, 18 Oct 2018 01:32:21 GMT

_Version update only_

## 3.0.0
Wed, 17 Oct 2018 21:04:49 GMT

### Breaking changes

- Removing unused exports that don't work in Node 10.

## 2.2.84
Wed, 17 Oct 2018 14:43:24 GMT

_Version update only_

## 2.2.83
Thu, 11 Oct 2018 23:26:07 GMT

_Version update only_

## 2.2.82
Tue, 09 Oct 2018 06:58:02 GMT

_Version update only_

## 2.2.81
Mon, 08 Oct 2018 16:04:27 GMT

_Version update only_

## 2.2.80
Sun, 07 Oct 2018 06:15:56 GMT

_Version update only_

## 2.2.79
Fri, 28 Sep 2018 16:05:35 GMT

_Version update only_

## 2.2.78
Wed, 26 Sep 2018 21:39:40 GMT

_Version update only_

## 2.2.77
Mon, 24 Sep 2018 23:06:40 GMT

_Version update only_

## 2.2.76
Mon, 24 Sep 2018 16:04:28 GMT

_Version update only_

## 2.2.75
Fri, 21 Sep 2018 16:04:42 GMT

_Version update only_

## 2.2.74
Thu, 20 Sep 2018 23:57:22 GMT

_Version update only_

## 2.2.73
Tue, 18 Sep 2018 21:04:56 GMT

_Version update only_

## 2.2.72
Mon, 10 Sep 2018 23:23:01 GMT

_Version update only_

## 2.2.71
Thu, 06 Sep 2018 01:25:26 GMT

### Patches

- Update "repository" field in package.json

## 2.2.70
Tue, 04 Sep 2018 21:34:10 GMT

_Version update only_

## 2.2.69
Mon, 03 Sep 2018 16:04:46 GMT

_Version update only_

## 2.2.68
Thu, 30 Aug 2018 22:47:34 GMT

_Version update only_

## 2.2.67
Thu, 30 Aug 2018 19:23:16 GMT

_Version update only_

## 2.2.66
Thu, 30 Aug 2018 18:45:12 GMT

_Version update only_

## 2.2.65
Wed, 29 Aug 2018 21:43:23 GMT

_Version update only_

## 2.2.64
Wed, 29 Aug 2018 06:36:50 GMT

_Version update only_

## 2.2.63
Thu, 23 Aug 2018 18:18:53 GMT

### Patches

- Republish all packages in web-build-tools to resolve GitHub issue #782

## 2.2.62
Wed, 22 Aug 2018 20:58:58 GMT

_Version update only_

## 2.2.61
Wed, 22 Aug 2018 16:03:25 GMT

_Version update only_

## 2.2.60
Tue, 21 Aug 2018 16:04:38 GMT

_Version update only_

## 2.2.59
Thu, 09 Aug 2018 21:58:02 GMT

_Version update only_

## 2.2.58
Thu, 09 Aug 2018 21:03:22 GMT

_Version update only_

## 2.2.57
Thu, 09 Aug 2018 16:04:24 GMT

_Version update only_

## 2.2.56
Tue, 07 Aug 2018 22:27:31 GMT

_Version update only_

## 2.2.55
Thu, 26 Jul 2018 23:53:43 GMT

_Version update only_

## 2.2.54
Thu, 26 Jul 2018 16:04:17 GMT

_Version update only_

## 2.2.53
Wed, 25 Jul 2018 21:02:57 GMT

_Version update only_

## 2.2.52
Fri, 20 Jul 2018 16:04:52 GMT

_Version update only_

## 2.2.51
Tue, 17 Jul 2018 16:02:52 GMT

_Version update only_

## 2.2.50
Fri, 13 Jul 2018 19:04:50 GMT

_Version update only_

## 2.2.49
Tue, 03 Jul 2018 21:03:31 GMT

_Version update only_

## 2.2.48
Fri, 29 Jun 2018 02:56:51 GMT

_Version update only_

## 2.2.47
Sat, 23 Jun 2018 02:21:20 GMT

_Version update only_

## 2.2.46
Fri, 22 Jun 2018 16:05:15 GMT

_Version update only_

## 2.2.45
Thu, 21 Jun 2018 08:27:29 GMT

_Version update only_

## 2.2.44
Tue, 19 Jun 2018 19:35:11 GMT

_Version update only_

## 2.2.43
Fri, 08 Jun 2018 08:43:52 GMT

_Version update only_

## 2.2.42
Thu, 31 May 2018 01:39:33 GMT

_Version update only_

## 2.2.41
Tue, 15 May 2018 02:26:45 GMT

_Version update only_

## 2.2.40
Tue, 15 May 2018 00:18:10 GMT

_Version update only_

## 2.2.39
Fri, 11 May 2018 22:43:14 GMT

_Version update only_

## 2.2.38
Fri, 04 May 2018 00:42:38 GMT

_Version update only_

## 2.2.37
Tue, 01 May 2018 22:03:20 GMT

_Version update only_

## 2.2.36
Mon, 30 Apr 2018 21:04:44 GMT

### Patches

- Internal refactoring to eliminate default exports

## 2.2.35
Fri, 27 Apr 2018 03:04:32 GMT

_Version update only_

## 2.2.34
Fri, 20 Apr 2018 16:06:11 GMT

_Version update only_

## 2.2.33
Thu, 19 Apr 2018 21:25:56 GMT

_Version update only_

## 2.2.32
Thu, 19 Apr 2018 17:02:06 GMT

_Version update only_

## 2.2.31
Tue, 03 Apr 2018 16:05:29 GMT

_Version update only_

## 2.2.30
Mon, 02 Apr 2018 16:05:24 GMT

_Version update only_

## 2.2.29
Tue, 27 Mar 2018 01:34:25 GMT

_Version update only_

## 2.2.28
Mon, 26 Mar 2018 19:12:42 GMT

_Version update only_

## 2.2.27
Sun, 25 Mar 2018 01:26:19 GMT

### Patches

- Change *.d.ts file path

## 2.2.26
Fri, 23 Mar 2018 00:34:53 GMT

### Patches

- Upgrade colors to version ~1.2.1

## 2.2.25
Thu, 22 Mar 2018 18:34:13 GMT

_Version update only_

## 2.2.24
Tue, 20 Mar 2018 02:44:45 GMT

_Version update only_

## 2.2.23
Sat, 17 Mar 2018 02:54:22 GMT

_Version update only_

## 2.2.22
Thu, 15 Mar 2018 20:00:50 GMT

_Version update only_

## 2.2.21
Thu, 15 Mar 2018 16:05:43 GMT

_Version update only_

## 2.2.20
Tue, 13 Mar 2018 23:11:32 GMT

_Version update only_

## 2.2.19
Mon, 12 Mar 2018 20:36:19 GMT

_Version update only_

## 2.2.18
Tue, 06 Mar 2018 17:04:51 GMT

_Version update only_

## 2.2.17
Fri, 02 Mar 2018 01:13:59 GMT

_Version update only_

## 2.2.16
Tue, 27 Feb 2018 22:05:57 GMT

_Version update only_

## 2.2.15
Wed, 21 Feb 2018 22:04:19 GMT

_Version update only_

## 2.2.14
Wed, 21 Feb 2018 03:13:29 GMT

_Version update only_

## 2.2.13
Sat, 17 Feb 2018 02:53:49 GMT

_Version update only_

## 2.2.12
Fri, 16 Feb 2018 22:05:23 GMT

_Version update only_

## 2.2.11
Fri, 16 Feb 2018 17:05:11 GMT

_Version update only_

## 2.2.10
Wed, 07 Feb 2018 17:05:11 GMT

_Version update only_

## 2.2.9
Fri, 26 Jan 2018 22:05:30 GMT

_Version update only_

## 2.2.8
Fri, 26 Jan 2018 17:53:38 GMT

### Patches

- Force a patch bump in case the previous version was an empty package

## 2.2.7
Fri, 26 Jan 2018 00:36:51 GMT

_Version update only_

## 2.2.6
Tue, 23 Jan 2018 17:05:28 GMT

### Patches

- Remove code which redirected warnings to stdout.

## 2.2.5
Thu, 18 Jan 2018 03:23:46 GMT

### Patches

- Enable package typings generated by api-extractor

## 2.2.4
Thu, 18 Jan 2018 00:48:06 GMT

_Version update only_

## 2.2.3
Wed, 17 Jan 2018 10:49:31 GMT

_Version update only_

## 2.2.2
Fri, 12 Jan 2018 03:35:22 GMT

_Version update only_

## 2.2.1
Thu, 11 Jan 2018 22:31:51 GMT

_Version update only_

## 2.2.0
Wed, 10 Jan 2018 20:40:01 GMT

### Minor changes

- Upgrade to Node 8

## 2.1.13
Sun, 07 Jan 2018 05:12:08 GMT

_Version update only_

## 2.1.12
Fri, 05 Jan 2018 20:26:45 GMT

_Version update only_

## 2.1.11
Fri, 05 Jan 2018 00:48:42 GMT

_Version update only_

## 2.1.10
Fri, 22 Dec 2017 17:04:46 GMT

_Version update only_

## 2.1.9
Tue, 12 Dec 2017 03:33:27 GMT

_Version update only_

## 2.1.8
Thu, 30 Nov 2017 23:59:09 GMT

_Version update only_

## 2.1.7
Thu, 30 Nov 2017 23:12:21 GMT

_Version update only_

## 2.1.6
Wed, 29 Nov 2017 17:05:37 GMT

_Version update only_

## 2.1.5
Tue, 28 Nov 2017 23:43:55 GMT

_Version update only_

## 2.1.4
Mon, 13 Nov 2017 17:04:50 GMT

_Version update only_

## 2.1.3
Mon, 06 Nov 2017 17:04:18 GMT

_Version update only_

## 2.1.2
Thu, 02 Nov 2017 16:05:24 GMT

### Patches

- lock the reference version between web build tools projects

## 2.1.1
Tue, 24 Oct 2017 18:17:12 GMT

_Version update only_

## 2.1.0
Fri, 22 Sep 2017 01:04:02 GMT

### Minor changes

- Upgrade to es6

## 2.0.7
Fri, 08 Sep 2017 01:28:04 GMT

### Patches

- Deprecate @types/es6-coll ections in favor of built-in typescript typings 'es2015.collection' a nd 'es2015.iterable'

## 2.0.6
Thu, 31 Aug 2017 18:41:18 GMT

_Version update only_

## 2.0.5
Wed, 30 Aug 2017 01:04:34 GMT

_Version update only_

## 2.0.4
Tue, 22 Aug 2017 13:04:22 GMT

_Version update only_

## 2.0.3
Tue, 25 Jul 2017 20:03:31 GMT

### Patches

- Upgrade to TypeScript 2.4

## 2.0.2
Fri, 23 Jun 2017 20:05:07 GMT

### Patches

- Initial open source release of this library

## 2.0.1
Thu, 25 May 2017 21:09:42 GMT

### Patches

- Dependency version change

## 2.0.0
Fri, 17 Feb 2017 23:09:23 GMT

### Breaking changes

- General availability

### Patches

- Locked version numbers for @types packages
- Updated .npmignore

## 1.0.2
Tue, 06 Dec 2016 20:44:26 GMT

### Patches

- Changes for RC0 release.

