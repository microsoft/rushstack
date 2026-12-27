// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import * as semver from 'semver';

import { Utilities } from './Utilities';

async function runNpmCommandAndCaptureOutputAsync(
  args: string[],
  workingDirectory: string,
  environment: { [key: string]: string | undefined }
): Promise<string> {
  const { stdout, stderr, signal, exitCode } = await Utilities.executeCommandAndCaptureOutputAsync({
    command: 'npm',
    args,
    workingDirectory,
    environment,
    keepEnvironment: true,
    captureExitCodeAndSignal: true
  });

  if (signal) {
    throw new Error(`The npm command was terminated by signal: ${signal}. Output: ${stdout} ${stderr}`);
  } else if (exitCode !== 0) {
    throw new Error(`The npm command failed with exit code: ${exitCode}. Output: ${stdout} ${stderr}`);
  } else {
    return stdout;
  }
}

export class Npm {
  public static async getPublishedVersionsAsync(
    packageName: string,
    packageVersion: string,
    workingDirectory: string,
    environment: { [key: string]: string | undefined },
    extraArgs: string[] = []
  ): Promise<string[]> {
    const versions: string[] = [];
    let packageSpec: string = packageName;
    try {
      const packageTime: string = await runNpmCommandAndCaptureOutputAsync(
        ['view', packageName, 'time', '--json', ...extraArgs],
        workingDirectory,
        environment
      );
      if (packageTime) {
        const parsedPackageTime: object | object[] = JSON.parse(packageTime);
        // NPM <= 11 returns an object, NPM >= 12 returns an array that contains the object
        const time: object = Array.isArray(parsedPackageTime) ? parsedPackageTime[0] : parsedPackageTime;
        Object.keys(time).forEach((v) => {
          if (semver.valid(v)) {
            versions.push(v);
          }
        });
      } else {
        // eslint-disable-next-line no-console
        console.log(`Package ${packageName} time value does not exist. Fall back to versions.`);
        // time property does not exist. It happens sometimes. Fall back to versions.
        // NPM also prints nothing if the package has no "latest" tag, so ask for the specific version.
        packageSpec = `${packageName}@${packageVersion}`;
        const packageVersions: string = await runNpmCommandAndCaptureOutputAsync(
          ['view', packageSpec, 'versions', '--json', ...extraArgs],
          workingDirectory,
          environment
        );
        if (packageVersions && packageVersions.length > 0) {
          const parsedPackageVersions: string | string[] = JSON.parse(packageVersions);
          // NPM <= 6 always returns an array, NPM >= 7 returns a string if the package has only one version available
          (Array.isArray(parsedPackageVersions) ? parsedPackageVersions : [parsedPackageVersions]).forEach(
            (version: string) => {
              versions.push(version);
            }
          );
        } else {
          // eslint-disable-next-line no-console
          console.log(`No version is found for ${packageName}`);
        }
      }
    } catch (e) {
      const error: Error = e;
      if (['E404', 'npm ERR! 404'].some((check) => error.message.includes(check))) {
        // eslint-disable-next-line no-console
        console.log(`Package ${packageSpec} does not exist in the registry.`);
      } else {
        // eslint-disable-next-line no-console
        console.log(`Failed to get NPM information about ${packageName}.`);
        throw error;
      }
    }
    return versions;
  }
}
