import { expect, it } from 'vitest';
import { {{MODULE_PASCAL}}Facade } from '../index.ts';

// Replace this with a test that runs one use case through the facade, with every dependency from
// outside the module faked (NTEST-006).
it('builds without the other modules', () => {
  expect(new {{MODULE_PASCAL}}Facade()).toBeInstanceOf({{MODULE_PASCAL}}Facade);
});
