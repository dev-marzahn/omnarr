import * as fc from 'fast-check';
import { describe, expect, test } from 'vite-plus/test';

import { signStreamToken, STREAM_TOKEN_LIFETIME_MS, type StreamClaims, streamPath, verifyStreamToken } from '../src/stream.ts';

const SECRET = 'a-stream-signing-secret-of-enough-length';
const NOW = 1_800_000_000_000;
const file: StreamClaims = {
  viewerId: 'viewer-1',
  path: '/data/library/movies/Film (2020)/Film (2020).mkv',
  kind: 'file',
  exp: NOW + STREAM_TOKEN_LIFETIME_MS,
};
const subtitle: StreamClaims = { viewerId: 'viewer-1', path: '/data/library/movies/Film (2020)/Film (2020).mkv', kind: 'subtitle', track: 3, exp: NOW + 1000 };

const flip = (text: string, at: number) => `${text.slice(0, at)}${text[at] === 'A' ? 'B' : 'A'}${text.slice(at + 1)}`;
const encodeJson = (value: unknown) => btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

describe('a signed token', () => {
  test.each([file, subtitle])('verifies to its claims before it expires (%o)', async (claims) => {
    expect(await verifyStreamToken(await signStreamToken(claims, SECRET), SECRET, NOW)).toEqual(claims);
  });

  test('is URL-safe and lives 6 hours', async () => {
    expect(await signStreamToken(file, SECRET)).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(STREAM_TOKEN_LIFETIME_MS).toBe(6 * 60 * 60 * 1000);
  });

  test('is refused at and after its expiry', async () => {
    const token = await signStreamToken(subtitle, SECRET);
    expect(await verifyStreamToken(token, SECRET, subtitle.exp - 1)).toEqual(subtitle);
    expect(await verifyStreamToken(token, SECRET, subtitle.exp)).toBeUndefined();
  });

  test('is refused under another secret', async () => {
    expect(await verifyStreamToken(await signStreamToken(file, SECRET), 'another-secret', NOW)).toBeUndefined();
  });

  test('refuses to sign claims outside the schema or with no secret', async () => {
    await expect(signStreamToken({ ...file, path: 'relative/file.mkv' }, SECRET)).rejects.toThrow();
    await expect(signStreamToken({ ...file, track: 2 } as StreamClaims, SECRET)).rejects.toThrow();
    await expect(signStreamToken(file, '')).rejects.toThrow();
  });
});

describe('a tampered token is refused', () => {
  test('every single changed character of the payload or the signature', async () => {
    const token = await signStreamToken(file, SECRET);
    const positions = Array.from({ length: token.length }, (_, at) => at).filter((at) => token[at] !== '.');
    const results = await Promise.all(positions.map((at) => verifyStreamToken(flip(token, at), SECRET, NOW)));
    expect(results.every((result) => result === undefined)).toBe(true);
  });

  test('a payload with other claims under the original signature', async () => {
    const [, signature] = (await signStreamToken(file, SECRET)).split('.');
    expect(await verifyStreamToken(`${encodeJson({ ...file, path: '/data/downloads/secret.mkv' })}.${signature}`, SECRET, NOW)).toBeUndefined();
  });

  test('malformed tokens are refused', async () => {
    for (const token of ['', '.', 'abc', 'a.b.c', `${encodeJson(file)}.`, `.${encodeJson(file)}`, 'a+b.c/d', 'YQ==.YQ==']) {
      expect(await verifyStreamToken(token, SECRET, NOW), token).toBeUndefined();
    }
    await fc.assert(
      fc.asyncProperty(fc.string(), async (token) => {
        expect(await verifyStreamToken(token, SECRET, NOW)).toBeUndefined();
      }),
      { numRuns: 40, seed: 1 },
    );
  });

  test('a signed payload that is not the claims', async () => {
    const { subtle } = crypto;
    const key = await subtle.importKey('raw', new TextEncoder().encode(SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const signed = async (payload: string) => {
      const signature = new Uint8Array(await subtle.sign('HMAC', key, new TextEncoder().encode(payload)));
      return `${payload}.${btoa(String.fromCharCode(...signature))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '')}`;
    };
    for (const payload of [
      encodeJson({ ...file, extra: true }),
      encodeJson({ ...file, kind: 'folder' }),
      encodeJson('text'),
      btoa('{not json').replace(/=+$/, ''),
    ]) {
      expect(await verifyStreamToken(await signed(payload), SECRET, NOW)).toBeUndefined();
    }
  });
});

test('each kind has its own route', () => {
  expect(streamPath('file', 'tok')).toBe('/v1/file/tok');
  expect(streamPath('subtitle', 'tok')).toBe('/v1/subtitle/tok');
});
