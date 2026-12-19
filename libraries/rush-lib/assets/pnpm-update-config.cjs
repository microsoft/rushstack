// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

'use strict';

process.once('message', async ({ files, config }) => {
  for (const file of files) {
    const { hooks } = require(file);
    if (hooks?.updateConfig) {
      config = await hooks.updateConfig(config);
      if (!config || typeof config !== 'object' || Array.isArray(config)) {
        throw new Error('Invalid PNPM updateConfig result.');
      }
    }
  }
  process.send({ excludeLinksFromLockfile: config.excludeLinksFromLockfile });
});
