import { signStreamToken, STREAM_TOKEN_LIFETIME_MS, streamPath, type StreamTarget } from '@omnarr/contracts/stream';

export type StreamSigner = (target: StreamTarget) => Promise<string>;

const streamSetUp = (): boolean => Boolean(process.env.STREAM_URL) || !process.env.SITE_URL;

export function streamSigner(now: number): StreamSigner | undefined {
  if (!streamSetUp()) return undefined;
  return async (target) => {
    const secret = process.env.STREAM_SIGNING_SECRET;
    if (!secret) throw new Error('STREAM_SIGNING_SECRET is not set on the deployment');
    const token = await signStreamToken({ ...target, exp: now + STREAM_TOKEN_LIFETIME_MS }, secret);
    return `${process.env.STREAM_URL ?? ''}${streamPath(target.kind, token)}`;
  };
}
