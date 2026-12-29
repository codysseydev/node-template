import cors from '@fastify/cors';
import { fastify, type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { describeError } from './describe-error.ts';
import { errorResponse, refusal, type DomainErrorStatus } from './error-response.ts';
import type { Logger } from './logger.ts';

export type HttpAppOptions = {
  readonly frontendOrigin: string;
  readonly bodyLimitBytes: number;
  readonly requestTimeoutMs: number;
  readonly domainErrors: readonly DomainErrorStatus[];
  readonly logger: Logger;
};

/** Builds the HTTP edge: limits, CORS and the one error body. `src/app.ts` adds the routes. */
export async function createHttpApp(options: HttpAppOptions): Promise<FastifyInstance> {
  const { domainErrors, logger } = options;

  const sendError = (
    error: unknown,
    request: FastifyRequest,
    reply: FastifyReply,
  ): FastifyReply => {
    const response = clientLeft(request) ? refusal(400) : errorResponse(error, domainErrors);
    if (response !== null) return reply.status(response.status).send(response.body);
    logger.error('A request failed', { error: describeError(error) });
    return reply.status(500).send({ message: 'Something went wrong.' });
  };

  const http = fastify({
    bodyLimit: options.bodyLimitBytes,
    // Fastify turns this limit of Node off by default (NSEC-002).
    requestTimeout: options.requestTimeoutMs,
    http: {
      // Node lets a request run for the longer of the two limits.
      headersTimeout: options.requestTimeoutMs,
      // Node looks for late requests every 30 seconds by default. This keeps the delay at a tenth.
      connectionsCheckingInterval: Math.ceil(options.requestTimeoutMs / 10),
    },
    // A request on an open connection is answered during the drain, not refused with a Fastify body.
    return503OnClosing: false,
    frameworkErrors: (error, request, reply) => {
      sendError(error, request, reply);
    },
  });
  http.setErrorHandler((error, request, reply) => sendError(error, request, reply));
  http.setNotFoundHandler((_request, reply) => {
    const { status, body } = refusal(404);
    return reply.status(status).send(body);
  });

  // During a drain each response closes its connection, or a keep-alive client holds the process (NREL-011).
  let draining = false;
  http.addHook('preClose', async () => {
    draining = true;
  });
  http.addHook('onSend', async (_request, reply) => {
    if (draining) reply.header('connection', 'close');
  });

  await http.register(cors, {
    origin: options.frontendOrigin,
    credentials: true,
    // A bare OPTIONS request gets the headers too. The plugin would answer it with its own text error.
    strictPreflight: false,
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
  });
  return http;
}

/** The client closed the connection before it had sent the whole request. Nobody reads the answer. */
function clientLeft({ raw }: FastifyRequest): boolean {
  return raw.destroyed && !raw.complete;
}
