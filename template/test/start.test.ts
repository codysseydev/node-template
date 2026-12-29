import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, it, onTestFinished } from 'vitest';
import { TEST_ENVIRONMENT } from './support/environment.ts';
import { freePort } from './support/ports.ts';

it('starts with Node, answers and stops on SIGTERM', { timeout: 20_000 }, async () => {
  const port = await freePort();
  const app = spawn(process.execPath, ['src/main.ts'], {
    cwd: join(import.meta.dirname, '..'),
    env: { ...process.env, ...TEST_ENVIRONMENT, PORT: String(port) },
    stdio: 'inherit',
  });
  onTestFinished(() => {
    app.kill('SIGKILL');
  });
  const exited = new Promise<number | null>((resolve) => {
    app.once('exit', (code) => resolve(code));
  });
  let status = 0;
  while (status === 0 && app.exitCode === null) {
    status = await fetch(`http://127.0.0.1:${port}/`).then(
      (response) => response.status,
      () => 0,
    );
    if (status === 0) await sleep(50);
  }
  app.kill('SIGTERM');
  const code = await exited;
  expect({ answered: status > 0, code }).toEqual({ answered: true, code: 0 });
});
