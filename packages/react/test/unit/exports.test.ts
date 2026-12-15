import * as entry from '@soniox/react';

import { publicExports } from '../../../core/test/utils/public-exports';

// The public surface of the package. A change of the snapshot is a change of
// the public API: update it only on purpose (`npx jest -u`).
describe('@soniox/react exports', () => {
  const surface = publicExports('react', entry);

  it('have no name that two export * provide: the bundled .d.ts would drop it', () => {
    expect(surface.ambiguous).toEqual([]);
  });

  it('match the public surface', () => {
    expect(surface.names).toMatchSnapshot();
  });
});
