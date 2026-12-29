import { z } from 'zod';

const origin = z
  .string()
  .refine(
    (value) => /^https?:/.test(value) && URL.canParse(value) && new URL(value).origin === value,
    {
      message:
        'must be one http(s) origin: scheme, host and port, with no path and no trailing slash',
    },
  );
const postgresUrl = z
  .string()
  .refine((value) => URL.canParse(value) && /^postgres(?:ql)?:$/.test(new URL(value).protocol), {
    message: 'must be a postgres:// URL',
  });
const wholeNumber = z
  .string()
  .regex(/^\d+$/, { message: 'must be a whole number' })
  .transform(Number);
const positive = wholeNumber.refine((value) => value > 0, { message: 'must be above 0' });
/** The largest delay of a timer in Node, which fires a longer one at once, and of a PostgreSQL time limit. */
const MAX_INT32 = 2_147_483_647;
/** The largest `max_connections` of PostgreSQL. */
const MAX_CONNECTIONS = 262_143;
const upTo = (limit: number) =>
  positive.refine((value) => value <= limit, { message: `must be at most ${limit}` });

const environmentSchema = z.object({
  APP_NAME: z.string().min(1),
  APP_ENVIRONMENT: z.string().min(1),
  HOST: z.string().min(1),
  PORT: wholeNumber.refine((value) => value <= 65_535, { message: 'must be a TCP port' }),
  FRONTEND_ORIGIN: origin,
  HTTP_BODY_LIMIT_BYTES: upTo(MAX_INT32),
  HTTP_REQUEST_TIMEOUT_MS: upTo(MAX_INT32),
  DATABASE_URL: postgresUrl,
  DATABASE_POOL_SIZE: upTo(MAX_CONNECTIONS),
  DATABASE_CONNECT_TIMEOUT_MS: upTo(MAX_INT32),
  DATABASE_QUERY_TIMEOUT_MS: upTo(MAX_INT32),
  DATABASE_MIGRATION_TIMEOUT_MS: upTo(MAX_INT32),
  SHUTDOWN_DEADLINE_MS: upTo(MAX_INT32),
});

export type Config = {
  readonly app: { readonly name: string; readonly environment: string };
  readonly http: {
    readonly host: string;
    readonly port: number;
    readonly frontendOrigin: string;
    readonly bodyLimitBytes: number;
    readonly requestTimeoutMs: number;
  };
  readonly database: {
    readonly url: string;
    readonly poolSize: number;
    readonly connectTimeoutMs: number;
    readonly queryTimeoutMs: number;
    /** Replaces `queryTimeoutMs` while migrations run: a backfill takes longer than a request may. */
    readonly migrationTimeoutMs: number;
  };
  readonly shutdownDeadlineMs: number;
};

/** Reads and checks the environment once. Throws an error that names each bad variable, never its value. */
export function readConfig(): Config {
  const parsed = environmentSchema.safeParse(process.env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map(
      (issue) => `${issue.path.join('.')}: ${issue.message}`,
    );
    throw new Error(`The environment is not valid.\n${problems.join('\n')}`);
  }
  const env = parsed.data;
  return {
    app: { name: env.APP_NAME, environment: env.APP_ENVIRONMENT },
    http: {
      host: env.HOST,
      port: env.PORT,
      frontendOrigin: env.FRONTEND_ORIGIN,
      bodyLimitBytes: env.HTTP_BODY_LIMIT_BYTES,
      requestTimeoutMs: env.HTTP_REQUEST_TIMEOUT_MS,
    },
    database: {
      url: env.DATABASE_URL,
      poolSize: env.DATABASE_POOL_SIZE,
      connectTimeoutMs: env.DATABASE_CONNECT_TIMEOUT_MS,
      queryTimeoutMs: env.DATABASE_QUERY_TIMEOUT_MS,
      migrationTimeoutMs: env.DATABASE_MIGRATION_TIMEOUT_MS,
    },
    shutdownDeadlineMs: env.SHUTDOWN_DEADLINE_MS,
  };
}
