// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { fork } from 'node:child_process';
import { createServer } from 'node:net';

setImmediate(() => {
  const command: string | undefined = process.argv[2];
  if (command === 'worker') {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        throw new Error('Expected a TCP listening address');
      }

      process.send!({ port: address.port });
    });
  } else if (command === 'dev') {
    process.on('message', (message) => {
      if (message === 'exit') {
        process.exit(0);
      } else if (message === 'spawn-worker') {
        const worker = fork(__filename, ['worker'], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
        worker.once('message', (workerInfo) => process.send!(workerInfo));
      }
    });
    process.stdout.write('Storybook fixture started\n');
    process.send!({ command, cwd: process.cwd() });
  }
});

export {};
