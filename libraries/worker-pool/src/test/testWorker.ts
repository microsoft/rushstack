// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { parentPort } from 'node:worker_threads';

parentPort!.on('message', (message: string | false) => {
  if (message === false) {
    parentPort!.close();
  } else {
    throw new Error(message);
  }
});
