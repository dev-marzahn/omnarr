import { STREAM_TOKEN_LIFETIME_MS, verifyStreamToken, type StreamTarget } from '@omnarr/contracts/stream';
import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test';

import { streamSigner } from '../convex/stream/sign';

const SECRET = 'test-stream-signing-secret-0123456789';
const NOW = 1_800_000_000_000;
const PATH = '/data/library/series/Show/Season 01/Show - S01E01.mkv';

beforeEach(() => vi.stubEnv('STREAM_SIGNING_SECRET', SECRET));
afterEach(() => vi.unstubAllEnvs());

function streamUrl(target: StreamTarget): Promise<string> {
  const signer = streamSigner(NOW);
  if (!signer) throw new Error('the stream service is not set up');
  return signer.sign(target);
}

const tokenOf = (url: string, kind: string) => url.split(`/v1/${kind}/`)[1]!;

test('a file URL on the configured stream URL carries a token the service verifies for 6 hours', async () => {
  vi.stubEnv('STREAM_URL', 'https://stream.example.net');
  const url = await streamUrl({ viewerId: 'viewer-1', path: PATH, kind: 'file' });
  expect(url).toMatch(/^https:\/\/stream\.example\.net\/v1\/file\/[\w-]+\.[\w-]+$/);
  const claims = { viewerId: 'viewer-1', path: PATH, kind: 'file', exp: NOW + STREAM_TOKEN_LIFETIME_MS };
  expect(await verifyStreamToken(tokenOf(url, 'file'), SECRET, NOW + STREAM_TOKEN_LIFETIME_MS - 1)).toEqual(claims);
  expect(await verifyStreamToken(tokenOf(url, 'file'), SECRET, NOW + STREAM_TOKEN_LIFETIME_MS)).toBeUndefined();
});

test('without a web URL or a stream URL the web app gets a path to resolve against this host and the stream port', async () => {
  const url = await streamUrl({ viewerId: 'viewer-1', path: PATH, kind: 'subtitle', track: 2 });
  expect(url).toMatch(/^\/v1\/subtitle\/[\w-]+\.[\w-]+$/);
  expect(await verifyStreamToken(tokenOf(url, 'subtitle'), SECRET, NOW)).toMatchObject({ kind: 'subtitle', track: 2 });
});

test('a web URL without a stream URL: the Player is not set up, and nothing is signed', () => {
  vi.stubEnv('SITE_URL', 'https://omnarr.example.net');
  expect(streamSigner(NOW)).toBeUndefined();
  vi.stubEnv('STREAM_URL', 'https://stream.example.net');
  expect(streamSigner(NOW)).toMatchObject({ expiresAt: NOW + STREAM_TOKEN_LIFETIME_MS });
});

test('no signing secret on the deployment signs nothing', async () => {
  vi.stubEnv('STREAM_SIGNING_SECRET', '');
  await expect(streamUrl({ viewerId: 'viewer-1', path: PATH, kind: 'file' })).rejects.toThrow('STREAM_SIGNING_SECRET');
});
