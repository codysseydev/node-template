import type { Logger } from '../../src/shared/logger.ts';

type Line = { readonly level: 'warn' | 'error'; readonly message: string };

/** Keeps the lines it gets, so a test can assert on them and the output stays clean. */
export class RecordingLogger implements Logger {
  readonly lines: Line[] = [];

  warn(message: string): void {
    this.lines.push({ level: 'warn', message });
  }

  error(message: string): void {
    this.lines.push({ level: 'error', message });
  }
}
