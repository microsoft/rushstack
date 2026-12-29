// Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT license.
// See LICENSE in the project root for license information.

import { Objects } from '../Objects';

describe(Objects.name, () => {
  describe(Objects.areDeepEqual.name, () => {
    it('distinguishes arrays from objects with the same own properties in either order', () => {
      const array: number[] = [1];
      const arrayLike: Record<string, number> = { length: 1 };
      arrayLike[0] = 1;

      expect(Objects.areDeepEqual<object>(arrayLike, array)).toEqual(false);
      expect(Objects.areDeepEqual<object>(array, arrayLike)).toEqual(false);
      expect(Objects.areDeepEqual<object>({ items: { length: 0 } }, { items: [] })).toEqual(false);
    });
  });
});
