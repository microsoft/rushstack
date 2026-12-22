// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { spawn } from 'node:child_process';
import type { ChildProcess, ChildProcessByStdio } from 'node:child_process';
import { once } from 'node:events';
import * as fs from 'node:fs';
import type { Readable } from 'node:stream';

import { POSIX_PROCESS_GROUP_OPS } from '../DaemonProcessGroup';
import { listLiveGroupMembers, listProcesses } from '../DaemonProcessList';
import { readProcessStat } from '../DaemonProcessStat';
import type { IProcessStat } from '../DaemonProcessStat';

import { waitUntilAsync } from './ProcessWaitFixture';

const linuxIt: jest.It = process.platform === 'linux' ? it : it.skip;
// Linux caps pid_max at 2^22, so this pid never exists.
const IMPOSSIBLE_PID: number = 4194305;
const DIGITS: RegExp = /^\d+$/;
// The child gives itself this name with process.title, which Linux applies through prctl. Starting a program
// through a link of this name doesn't work: on Ubuntu 26.04 sleep is uutils coreutils, which exits at once
// under another name, and Node.js 24 and later rename their main thread at startup.
const COMMAND_NAME: string = 'a) b (c';
const NAMED_IDLE_SCRIPT: string = `process.title = ${JSON.stringify(COMMAND_NAME)}; setTimeout(() => {}, 30000);`;
// The shell starts a 1 s sleep and then becomes a 30 s sleep, which never reaps it, so the first stays a zombie.
const ZOMBIE_PARENT_SCRIPT: string = 'sleep 1 & echo $!; exec sleep 30';

/** The raw `/proc/<pid>/stat` record, or `''` when it cannot be read. */
function readStatText(pid: number): string {
  try {
    return fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
  } catch {
    return '';
  }
}

linuxIt('reads the group, session and start time of a live process', () => {
  const self: IProcessStat | undefined = readProcessStat(process.pid);
  expect(self).toMatchObject({
    pid: process.pid,
    groupId: POSIX_PROCESS_GROUP_OPS.ownGroupId(),
    exited: false
  });
  expect(self?.startTime).toMatch(DIGITS);
  expect(readProcessStat(IMPOSSIBLE_PID)).toBeUndefined();
});

linuxIt('lists the live members of a process group', () => {
  const members: IProcessStat[] = listLiveGroupMembers(Number(POSIX_PROCESS_GROUP_OPS.ownGroupId()));
  expect(members.map((member: IProcessStat) => member.pid)).toContain(process.pid);
});

linuxIt('lists every process that has a /proc record, zombies included', async () => {
  const parent: ChildProcessByStdio<null, Readable, null> = spawn('/bin/sh', ['-c', ZOMBIE_PARENT_SCRIPT], {
    stdio: ['ignore', 'pipe', 'ignore']
  });
  const zombiePid: number = Number(String(await once(parent.stdout, 'data')).trim());
  const becameZombie: boolean = await waitUntilAsync(() => readProcessStat(zombiePid)?.exited === true);
  const listed: IProcessStat[] = listProcesses().filter((stat: IProcessStat) =>
    [process.pid, process.ppid, zombiePid].includes(stat.pid)
  );
  parent.kill('SIGKILL');
  await once(parent, 'exit');
  expect({ becameZombie, listed: listed.map(({ pid, exited }: IProcessStat) => ({ pid, exited })) }).toEqual({
    becameZombie: true,
    listed: expect.arrayContaining([
      { pid: process.ppid, exited: false },
      { pid: process.pid, exited: false },
      { pid: zombiePid, exited: true }
    ])
  });
});

linuxIt('parses a command name that contains spaces and parentheses', async () => {
  const child: ChildProcess = spawn(process.execPath, ['-e', NAMED_IDLE_SCRIPT], {
    detached: true,
    stdio: 'ignore'
  });
  await once(child, 'spawn');
  const pid: number = Number(child.pid);
  // The name appears only once the child's script has run.
  const named: boolean = await waitUntilAsync(() => readStatText(pid).includes(`(${COMMAND_NAME}) `));
  const stat: IProcessStat | undefined = readProcessStat(pid);
  child.kill('SIGKILL');
  await once(child, 'exit');
  expect({ named, stat }).toMatchObject({
    named: true,
    stat: { pid, groupId: pid, sessionId: pid, exited: false }
  });
  expect(stat?.startTime).toMatch(DIGITS);
});
