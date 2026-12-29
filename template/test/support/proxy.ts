import { once } from 'node:events';
import { connect, createServer, type Socket } from 'node:net';
import { onTestFinished } from 'vitest';
import { portOf } from './ports.ts';

/** Passes connections on to the server of `target`. A frozen one stays open and never carries another byte. */
export async function startProxy(target: string): Promise<{
  url: string;
  freezeOpenConnections(): void;
  resetConnectionsThatSend(text: string): void;
}> {
  const url = new URL(target);
  const { hostname, port } = url;
  const sockets = new Set<Socket>();
  let forbidden: string | null = null;
  const server = createServer((incoming) => {
    const outgoing = connect(Number(port), hostname);
    for (const socket of [incoming, outgoing]) {
      sockets.add(socket);
      socket.on('error', () => socket.destroy());
    }
    incoming.on('data', (data) => {
      if (forbidden !== null && data.includes(forbidden)) incoming.resetAndDestroy();
    });
    incoming.pipe(outgoing).pipe(incoming);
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
  };
}
