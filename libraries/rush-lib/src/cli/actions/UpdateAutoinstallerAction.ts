// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import type { RushCommandLineParser } from '../RushCommandLineParser';
import type { Autoinstaller } from '../../logic/Autoinstaller';
import { BaseAutoinstallerAction } from './BaseAutoinstallerAction';

export class UpdateAutoinstallerAction extends BaseAutoinstallerAction {
  public constructor(parser: RushCommandLineParser) {
    super({
      actionName: 'update-autoinstaller',
      summary: 'Updates autoinstaller package dependencies',
      documentation:
        'Use this command to regenerate the shrinkwrap file for an autoinstaller folder. ' +
        'With PNPM 11 or newer, configure the autoinstaller in its own pnpm-workspace.yaml. ' +
        'If package.json still contains supported pnpm settings, Rush generates that YAML instead. ' +
        'To manage it yourself, remove the pnpm field and replace the generated file.',
      parser
    });
  }

  protected async prepareAsync(autoinstaller: Autoinstaller): Promise<void> {
    // Do not run `autoinstaller.prepareAsync` here. It tries to install the autoinstaller with
    // --frozen-lockfile or equivalent, which will fail if the autoinstaller's dependencies
    // have been changed.
    await autoinstaller.updateAsync();
  }
}
