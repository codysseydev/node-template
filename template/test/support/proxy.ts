import { once } from 'node:events';
import { connect, createServer, type Socket } from 'node:net';
import { onTestFinished } from 'vitest';
import { portOf } from './ports.ts';

type Address = { readonly host: string; readonly port: number };

/** Passes connections on to `target`. A frozen one stays open and never carries another byte. */
export async function startProxy(
  target: Address,
): Promise<{ port: number; freezeOpenConnections(): void }> {
  const sockets = new Set<Socket>();
  const server = createServer((incoming) => {
    const outgoing = connect(target.port, target.host);
    for (const socket of [incoming, outgoing]) {
      sockets.add(socket);
      socket.on('error', () => socket.destroy());
    }
    incoming.pipe(outgoing).pipe(incoming);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  onTestFinished(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  return {
    port: portOf(server),
    freezeOpenConnections() {
      for (const socket of sockets) socket.unpipe().pause();
    },
  };
}
