import { InvalidInput, MissingBody } from './parse-input.ts';

/** The one error body of the API (NHTTP-009). `errors` holds the messages per field of failed input. */
type ErrorBody = {
  readonly message: string;
  readonly errors?: Readonly<Record<string, readonly string[]>>;
};

type ErrorResponse = { readonly status: number; readonly body: ErrorBody };

/** A domain error class and the status it answers. `src/app.ts` lists them (NHTTP-008). */
export type DomainErrorStatus = {
  readonly error: abstract new (...args: never[]) => Error;
  readonly status: number;
};

const SERVER_MESSAGES = new Map([
  [400, 'The request could not be read.'],
  [404, 'Not found.'],
  [405, 'This method is not allowed here.'],
  [408, 'The request took too long.'],
  [413, 'The request body is too large.'],
  [415, 'This content type is not supported.'],
]);

/** The status and body for a request that the server refused before any endpoint ran. */
export function refusal(status: number): ErrorResponse {
  return {
    status,
    body: { message: SERVER_MESSAGES.get(status) ?? 'The request was refused.' },
  };
}

/** Maps a thrown error to a response, or returns null when the error is unexpected (NHTTP-010). */
export function errorResponse(
  error: unknown,
  domainErrors: readonly DomainErrorStatus[],
): ErrorResponse | null {
  if (error instanceof InvalidInput) {
    return { status: 422, body: { message: error.message, errors: error.errors } };
  }
  if (error instanceof MissingBody) return { status: 400, body: { message: error.message } };
  if (!(error instanceof Error)) return null;
  const known = domainErrors.find((entry) => error instanceof entry.error);
  if (known !== undefined) return { status: known.status, body: { message: error.message } };
  const status = serverRefusalStatus(error);
  return status === null ? null : refusal(status);
}

/** The status of an error that Fastify itself raised for a bad request, recognised by its `FST_` code. */
function serverRefusalStatus(error: Error): number | null {
  if (!('code' in error) || typeof error.code !== 'string') return null;
  if (!('statusCode' in error) || typeof error.statusCode !== 'number') return null;
  const isRefusal = error.statusCode >= 400 && error.statusCode < 500;
  return error.code.startsWith('FST_') && isRefusal ? error.statusCode : null;
}
