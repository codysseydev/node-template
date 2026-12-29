import type { z } from 'zod';

type FieldErrors = Readonly<Record<string, readonly string[]>>;

/** Request input that failed its schema. The HTTP edge answers 422 with the messages per field. */
export class InvalidInput extends Error {
  readonly errors: FieldErrors;

  constructor(errors: FieldErrors) {
    super('The given data was invalid.');
    this.name = 'InvalidInput';
    this.errors = errors;
  }
}

/** A request without the body that the endpoint needs. The HTTP edge answers 400. */
export class MissingBody extends Error {
  constructor() {
    super('The request needs a body.');
    this.name = 'MissingBody';
  }
}

/** Parses request input at the HTTP edge (NHTTP-003). `input` is undefined only for a missing body. */
export function parseInput<Schema extends z.ZodType>(
  schema: Schema,
  input: unknown,
): z.infer<Schema> {
  if (input === undefined) throw new MissingBody();
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  const messages = new Map<string, string[]>();
  for (const issue of parsed.error.issues) {
    const field = issue.path.join('.');
    messages.set(field, [...(messages.get(field) ?? []), issue.message]);
  }
  throw new InvalidInput(Object.fromEntries(messages));
}
