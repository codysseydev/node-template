import { expect, it } from 'vitest';
import { GetStatusHandler } from '../get-status.handler.ts';

const app = { name: 'sample', environment: 'testing' };

it.each([true, false])('reports the app and databaseReachable: %s', async (reachable) => {
  const handler = new GetStatusHandler(app, { isReachable: async () => reachable });

  expect(await handler.handle()).toEqual({
    app: 'sample',
    environment: 'testing',
    databaseReachable: reachable,
  });
});
