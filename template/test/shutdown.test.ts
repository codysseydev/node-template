import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { Agent, get } from 'node:http';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, it, onTestFinished } from 'vitest';
import { TEST_ENVIRONMENT } from './support/environment.ts';
import { freePort, portOf } from './support/ports.ts';

/** A database server that accepts a connection and never answers, so a request waits for the time limit. */
async function silentServer(): Promise<{ port: number; connected: Promise<unknown> }> {
  const server = createServer((socket) => {
    socket.on('error', () => socket.destroy());
    onTestFinished(() => {
      socket.destroy();
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  onTestFinished(() => {
    server.close();
  });
  return { port: portOf(server), connected: once(server, 'connection') };
}

/** Starts the app, opens one request that waits for the database and sends SIGTERM while it is open. */
async function stopDuringARequest(limits: { connectTimeoutMs: number; deadlineMs: number }) {
  const database = await silentServer();
  const port = await freePort();
  const app = spawn(process.execPath, ['src/main.ts'], {
    cwd: join(import.meta.dirname, '..'),
    env: {
      ...process.env,
      ...TEST_ENVIRONMENT,
      PORT: String(port),
      DATABASE_URL: `postgres://app:app@127.0.0.1:${database.port}/app`,
      DATABASE_CONNECT_TIMEOUT_MS: String(limits.connectTimeoutMs),
      SHUTDOWN_DEADLINE_MS: String(limits.deadlineMs),
    },
    stdio: 'ignore',
  });
  onTestFinished(() => {
    app.kill('SIGKILL');
  });
  const exit = new Promise<number | null>((resolve) => {
    app.once('exit', (code) => resolve(code));
  });
  const origin = `http://127.0.0.1:${port}`;
  const answers = () =>
    fetch(origin).then(
      () => true,
      () => false,
    );
  while (!(await answers())) await sleep(50);

  const agent = new Agent({ keepAlive: true });
  onTestFinished(() => {
    agent.destroy();
  });
  let settled = false;
  const response = new Promise<number | undefined>((resolve) => {
    get(`${origin}/api/health/status`, { agent }, (incoming) => {
      incoming.resume();
      resolve(incoming.statusCode);
    }).once('error', () => resolve(undefined));
  }).finally(() => {
    settled = true;
  });
  await database.connected;
  app.kill('SIGTERM');
  while (await answers()) await sleep(20);
  const refusedDuringTheRequest = !settled;
  return { refusedDuringTheRequest, response: await response, code: await exit };
}

it('answers the open request, refuses new ones and exits with 0', { timeout: 30_000 }, async () => {
  expect(await stopDuringARequest({ connectTimeoutMs: 3000, deadlineMs: 8000 })).toEqual({
    refusedDuringTheRequest: true,
    response: 200,
    code: 0,
  });
});

it('exits with an error at the deadline', { timeout: 30_000 }, async () => {
  expect(await stopDuringARequest({ connectTimeoutMs: 15_000, deadlineMs: 2000 })).toEqual({
    refusedDuringTheRequest: true,
    response: undefined,
    code: 1,
  });
});
