type LogFields = Readonly<Record<string, string | number | boolean>>;

/** Every field is named by the caller. Never pass a request, a config object or an error (NSEC-020). */
export type Logger = {
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
};

/** Writes one JSON object per line to standard error. */
export class JsonLogger implements Logger {
  warn(message: string, fields: LogFields = {}): void {
    console.warn(JSON.stringify({ level: 'warn', message, ...fields }));
  }

  error(message: string, fields: LogFields = {}): void {
    console.error(JSON.stringify({ level: 'error', message, ...fields }));
  }
}
