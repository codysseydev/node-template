import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig } from 'vitest/config';

// Local runs read TEST_DATABASE_URL from .env. A variable that is already set wins.
const envFile = join(import.meta.dirname, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    // The flag of the start command, since a dependency may still use `__proto__` (NSEC-014).
    execArgv: ['--disable-proto=delete'],
  },
});
