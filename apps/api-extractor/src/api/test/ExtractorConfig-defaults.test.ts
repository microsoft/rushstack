// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

describe('ExtractorConfig default settings', () => {
  it('does not read a file from disk when the module is loaded', async () => {
    // When API Extractor is bundled, its own files are not next to the bundle.
    await jest.isolateModulesAsync(async () => {
      const { JsonFile } = await import('@rushstack/node-core-library');
      const loadSpy: jest.SpyInstance = jest.spyOn(JsonFile, 'load');
      await import('../ExtractorConfig');
      expect(loadSpy).not.toHaveBeenCalled();
    });
  });
});
