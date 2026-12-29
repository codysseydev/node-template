import { once } from 'node:events';
import { connect, createServer, type Socket } from 'node:net';
import { onTestFinished } from 'vitest';
import { portOf } from './ports.ts';

/** ReadyForQuery, the last message of a login. */
const READY = Buffer.from('Z\0\0\0\u0005I');
/** ErrorResponse, as PostgreSQL sends it before it ends a connection. */
const ENDED_FIELDS = 'SFATAL\0C57P01\0Mterminating connection due to administrator command\0\0';
const ENDED = Buffer.from(`E\0\0\0${String.fromCodePoint(ENDED_FIELDS.length + 4)}${ENDED_FIELDS}`);

/** Passes connections on to the server of `target`. A frozen one stays open and never carries another byte. */
export async function startProxy(target: string): Promise<{
  url: string;
  freezeOpenConnections(): void;
  resetConnectionsThatSend(text: string): void;
  endNextConnectionAfterLogin(): void;
}> {
  const url = new URL(target);
  const { hostname, port } = url;
  const sockets = new Set<Socket>();
  let forbidden: string | null = null;
  let endAfterLogin = false;
  const server = createServer((incoming) => {
    const outgoing = connect(Number(port), hostname);
    for (const socket of [incoming, outgoing]) {
      sockets.add(socket);
      socket.on('error', () => socket.destroy());
    }
    incoming.on('data', (data) => {
      if (forbidden !== null && data.includes(forbidden)) incoming.resetAndDestroy();
    });
    incoming.pipe(outgoing);
    if (!endAfterLogin) {
      outgoing.pipe(incoming);
      return;
    }
    endAfterLogin = false;
    outgoing.on('data', (data: Buffer) => {
      // One write, so the client reads the end of the login and the end of the connection together.
      if (data.subarray(-READY.length).equals(READY)) incoming.end(Buffer.concat([data, ENDED]));
      else incoming.write(data);
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  onTestFinished(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  url.host = `127.0.0.1:${portOf(server)}`;
  return {
    url: url.href,
    freezeOpenConnections() {
      for (const socket of sockets) socket.unpipe().pause();
    },
    resetConnectionsThatSend(text) {
      forbidden = text;
    },
    endNextConnectionAfterLogin() {
      endAfterLogin = true;
    },
  };
}
