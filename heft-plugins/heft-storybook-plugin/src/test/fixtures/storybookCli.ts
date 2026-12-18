// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

setImmediate(() => {
  const command: string | undefined = process.argv[2];
  if (command === 'dev') {
    process.on('message', (message) => {
      if (message === 'exit') {
        process.exit(0);
      }
    });
    process.stdout.write('Storybook fixture started\n');
    process.send!({ command, cwd: process.cwd() });
  }
});

export {};
