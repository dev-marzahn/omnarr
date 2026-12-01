import { createServer, type Server } from 'node:http';

import { dataLayout, type DataLayout } from '../fs/layout.ts';
import { readSecret } from '../secrets.ts';
import { ffmpegRemux } from './remux.ts';
import { streamService, type StreamServiceOptions } from './service.ts';
import { cachedSubtitles, ffmpegWebVtt, MAX_SUBTITLE_BYTES } from './webVtt.ts';

export const STREAM_PORT = 3212;
const SECRETS_DIR = '/run/omnarr/stream-secrets';

export function streamServer(options: StreamServiceOptions): Server {
  const handle = streamService(options);
  return createServer((request, response) => {
    handle(request, response).catch(() => {
      if (response.headersSent) response.destroy();
      else response.writeHead(500).end();
    });
  });
}

export const servedRootsOf = ({ library, ladder }: DataLayout): readonly string[] => [library, ladder];

const originOf = (url: string | undefined): string | undefined => (url ? new URL(url).origin : undefined);

export function streamOptions(env: NodeJS.ProcessEnv): StreamServiceOptions {
  return {
    secret: readSecret('stream_signing_secret', SECRETS_DIR),
    servedRoots: servedRootsOf(dataLayout(env.DATA_DIR || '/data')),
    web: { webUrl: originOf(env.OMNARR_WEB_URL), webPort: env.OMNARR_WEB_PORT || undefined },
    subtitles: cachedSubtitles(ffmpegWebVtt, { maxRuns: 2, maxBytes: 4 * MAX_SUBTITLE_BYTES }),
    remux: ffmpegRemux(),
  };
}

export async function serveStream(env: NodeJS.ProcessEnv, log: (line: string) => void): Promise<number> {
  let options: StreamServiceOptions;
  try {
    options = streamOptions(env);
  } catch (error) {
    log(`[stream] failed: ${(error as Error).message}`);
    return 1;
  }
  const server = streamServer(options);
  await new Promise<void>((resolve) => server.listen(STREAM_PORT, resolve));
  log(`[stream] listening on ${STREAM_PORT}`);
  await new Promise<void>((resolve) => {
    const stop = () => {
      server.close(() => resolve());
      server.closeAllConnections();
    };
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
  });
  return 0;
}
