import { connect, createServer, type AddressInfo, type Socket } from 'node:net';
import { pipeline } from 'node:stream/promises';
import { setTimeout as pause } from 'node:timers/promises';

const BETWEEN_SLOW_PIECES_MS = 1_000;

export type StreamRelay = {
  browserArgs: string[];
  slowAfter(bytes: number): void;
  fullSpeed(): void;
  cutConnections(): void;
};

export async function relayStream(streamPort: number): Promise<StreamRelay> {
  const connections = new Set<Socket>();
  let fastBytesLeft = Infinity;

  async function* paced(pieces: AsyncIterable<Buffer>): AsyncGenerator<Buffer> {
    for await (const piece of pieces) {
      if (fastBytesLeft <= 0) await pause(BETWEEN_SLOW_PIECES_MS);
      fastBytesLeft -= piece.length;
      yield piece;
    }
  }

  const relay = createServer((browserSide) => {
    connections.add(browserSide);
    browserSide.once('close', () => connections.delete(browserSide));
    const streamSide = connect(streamPort, '127.0.0.1');
    void Promise.allSettled([pipeline(browserSide, streamSide), pipeline(streamSide, paced, browserSide)]);
  });
  await new Promise<void>((resolve, reject) => {
    relay.once('error', reject);
    relay.listen(0, '127.0.0.1', resolve);
  });
  relay.unref();
  const { port } = relay.address() as AddressInfo;

  return {
    browserArgs: [`--host-resolver-rules=MAP 127.0.0.1:${streamPort} 127.0.0.1:${port}`],
    slowAfter: (bytes) => void (fastBytesLeft = bytes),
    fullSpeed: () => void (fastBytesLeft = Infinity),
    cutConnections: () => connections.forEach((connection) => connection.destroy()),
  };
}
