import { buildApp } from './app.ts';
import { readConfig } from './config/config.ts';
import { describeError } from './shared/describe-error.ts';

const config = readConfig();
const app = await buildApp(config);

process.once('SIGTERM', () => {
  setTimeout(() => process.exit(1), config.shutdownDeadlineMs).unref();
  app.close().catch((error: unknown) => {
    console.error('The shutdown failed', describeError(error));
    process.exitCode = 1;
  });
});

await app.http.listen({ host: config.http.host, port: config.http.port });
