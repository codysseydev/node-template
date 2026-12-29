import { once } from 'node:events';
import { request } from 'node:http';
import { connect } from 'node:net';
import { text } from 'node:stream/consumers';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { portOf } from '../../../test/support/ports.ts';
import { RecordingLogger } from '../../../test/support/recording-logger.ts';
import { createHttpApp, type HttpAppOptions } from '../http-app.ts';
import { parseInput } from '../parse-input.ts';

const ORIGIN = 'http://localhost:3000';
const JSON_TYPE = { 'content-type': 'application/json' };

class NoteNotFound extends Error {}

let http: FastifyInstance;
let url: string;
let logger: RecordingLogger;
let handled: unknown[];

const options = (): HttpAppOptions => ({
  frontendOrigin: ORIGIN,
  bodyLimitBytes: 100,
  requestTimeoutMs: 5000,
  domainErrors: [{ error: NoteNotFound, status: 404 }],
  logger,
});

beforeEach(async () => {
  logger = new RecordingLogger();
  handled = [];
  http = await createHttpApp(options());
  const schema = z.object({ title: z.string().min(1) });
  http.post('/notes', async ({ body }) => {
    const note = parseInput(schema, body);
    handled.push(note);
    return { data: note };
  });
  http.get('/missing', async () => {
    throw new NoteNotFound('There is no such note.');
  });
  http.get('/broken', async () => {
    throw Object.assign(new Error('select * from secrets'), { statusCode: 404 });
  });
  url = await http.listen({ host: '127.0.0.1', port: 0 });
});
afterEach(async () => {
  await http.close();
});

async function answer(
  path: string,
  init?: RequestInit,
): Promise<{ status: number; body: unknown }> {
  const response = await fetch(url + path, init);
  return { status: response.status, body: await response.json() };
}
const post = (body?: string, headers: Record<string, string> = JSON_TYPE) =>
  answer('/notes', { method: 'POST', headers, body });

it('passes parsed input to the endpoint', async () => {
  expect(await post('{"title":"First","extra":1}')).toEqual({
    status: 200,
    body: { data: { title: 'First' } },
  });
});

it('answers 422 with the messages per field for input that fails its schema', async () => {
  expect(await post('{"title":1}')).toEqual({
    status: 422,
    body: {
      message: 'The given data was invalid.',
      errors: { title: ['Invalid input: expected string, received number'] },
    },
  });
});

it.each([
  ['a missing body', undefined, {}, 400, 'The request needs a body.'],
  ['an empty JSON body', '', JSON_TYPE, 400, 'The request could not be read.'],
  ['a body that is not JSON', '{"title"', JSON_TYPE, 400, 'The request could not be read.'],
  [
    'another content type',
    'a',
    { 'content-type': 'a/b' },
    415,
    'This content type is not supported.',
  ],
])('refuses %s', async (_name, body, headers, status, message) => {
  expect(await post(body, headers)).toEqual({ status, body: { message } });
  expect(handled).toEqual([]);
});

it('gives an unknown route and an unreadable URL the same error body', async () => {
  expect(await answer('/nowhere')).toEqual({ status: 404, body: { message: 'Not found.' } });
  expect(await answer('/%zz')).toEqual({
    status: 400,
    body: { message: 'The request could not be read.' },
  });
});

it('maps a domain error to its status and keeps its message', async () => {
  expect(await answer('/missing')).toEqual({
    status: 404,
    body: { message: 'There is no such note.' },
  });
  expect(logger.lines).toEqual([]);
});

it('logs an unexpected error once and answers a generic 500, whatever status the error carries', async () => {
  expect(await answer('/broken')).toEqual({
    status: 500,
    body: { message: 'Something went wrong.' },
  });
  expect(logger.lines).toEqual([{ level: 'error', message: 'A request failed' }]);
});

it.each([{ 'content-length': '200' }, { 'transfer-encoding': 'chunked' }])(
  'refuses a body over the limit, sent with %j',
  async (framing) => {
    const outgoing = request(`${url}/notes`, {
      method: 'POST',
      headers: { ...JSON_TYPE, ...framing },
    });
    // The socket may close before the client has read the 413 (NSEC-001).
    const refused = new Promise<string>((resolve) => {
      outgoing.once('response', (response) => {
        text(response).then(
          (body) => resolve(`${response.statusCode} ${body}`),
          () => resolve('closed'),
        );
      });
      outgoing.once('error', () => resolve('closed'));
    });
    outgoing.end(`{"title":"${'a'.repeat(188)}"}`);

    expect(['closed', '413 {"message":"The request body is too large."}']).toContain(await refused);
    expect(handled).toEqual([]);
  },
);

it.each([
  ['its headers', 'POST /notes HTTP/1.1\r\nHost: a\r\n'],
  [
    'its body',
    'POST /notes HTTP/1.1\r\nHost: a\r\nContent-Type: application/json\r\nContent-Length: 50\r\n\r\n{',
  ],
])('ends a request that stops in %s soon after the time limit', async (_part, start) => {
  await http.close();
  http = await createHttpApp({ ...options(), requestTimeoutMs: 500 });
  http.post('/notes', async () => ({}));
  url = await http.listen({ host: '127.0.0.1', port: 0 });
  const socket = connect(portOf(http.server), '127.0.0.1');
  const started = performance.now();
  socket.write(start);
  socket.resume();
  await once(socket, 'close');

  const waited = performance.now() - started;
  expect(waited).toBeGreaterThan(400);
  expect(waited).toBeLessThan(3000);
  expect(logger.lines).toEqual([]);
});

it('does not log a client that leaves during its request as an error', async () => {
  await http.close();
  http = await createHttpApp(options());
  const failed = Promise.withResolvers<void>();
  http.addHook('onError', async () => {
    failed.resolve();
  });
  http.post('/notes', async (incoming) => {
    handled.push(incoming.body);
  });
  await http.listen({ host: '127.0.0.1', port: 0 });
  const socket = connect(portOf(http.server), '127.0.0.1');
  socket.write(
    'POST /notes HTTP/1.1\r\nHost: a\r\nContent-Type: application/json\r\nContent-Length: 50\r\n\r\n{',
  );
  await once(http.server, 'request');
  socket.destroy();
  await failed.promise;
  await new Promise((resolve) => setImmediate(resolve));

  expect(logger.lines).toEqual([]);
  expect(handled).toEqual([]);
});

it('answers a bare OPTIONS request without an error', async () => {
  expect((await fetch(`${url}/notes`, { method: 'OPTIONS' })).status).toBe(204);
});

it('lets the frontend origin, and no other, read a response with cookies', async () => {
  const preflight = await fetch(`${url}/notes`, {
    method: 'OPTIONS',
    headers: { origin: 'https://elsewhere.test', 'access-control-request-method': 'DELETE' },
  });

  expect(preflight.status).toBe(204);
  expect(preflight.headers.get('access-control-allow-origin')).toBe(ORIGIN);
  expect(preflight.headers.get('access-control-allow-credentials')).toBe('true');
  expect(preflight.headers.get('access-control-allow-methods')).toContain('DELETE');
});

it('closes a keep-alive connection after the response it sends during a drain', async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await http.close();
  http = await createHttpApp(options());
  http.get('/slow', async () => {
    entered.resolve();
    await release.promise;
    return { data: 'done' };
  });
  url = await http.listen({ host: '127.0.0.1', port: 0 });

  const response = fetch(`${url}/slow`);
  await entered.promise;
  const closed = once(http.server, 'close');
  const closing = http.close();
  await new Promise((resolve) => setImmediate(resolve));
  release.resolve();

  expect((await response).headers.get('connection')).toBe('close');
  await Promise.all([closing, closed]);
});
