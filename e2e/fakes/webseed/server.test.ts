// The web-seed server: BEP 19 files over HTTP with ranges, and
// the stall and slow modes the torrents e2e uses.
import type { AddressInfo } from 'node:net';

import * as fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, test } from 'vite-plus/test';

import { createWebSeed } from './server.ts';

const content = new Uint8Array(1000).map((_, i) => i % 256);
const SEEDED = 'ab'.repeat(20);
const sleeps: number[] = [];
const seed = createWebSeed(
  [
    { name: 'Good.mkv', content },
    { name: 'Stalled.mkv', content, mode: 'stall' },
    { name: 'Slow.mkv', content, mode: { bytesPerSecond: 2000 } },
  ],
  {
    peer: { seededHashes: [SEEDED], peerPort: 6881 },
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  },
);
let base: string;
beforeAll(async () => {
  await new Promise<void>((resolve) => seed.server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(seed.server.address() as AddressInfo).port}/files`;
});
afterAll(() => {
  seed.server.closeAllConnections();
  return new Promise<void>((resolve) => seed.server.close(() => resolve()));
});

describe('the web seed', () => {
  test('serves a file by its name, as a client appends it to a url-list entry ending in /', async () => {
    const before = seed.requests('Good.mkv');
    const res = await fetch(`${base}/Good.mkv`);
    expect([res.status, res.headers.get('content-length'), res.headers.get('accept-ranges')]).toEqual([200, '1000', 'bytes']);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(content);
    expect(seed.requests('Good.mkv')).toBe(before + 1);

    const head = await fetch(`${base}/Good.mkv`, { method: 'HEAD' });
    expect([head.status, head.headers.get('content-length'), (await head.arrayBuffer()).byteLength]).toEqual([200, '1000', 0]);

    const badRange = await fetch(`${base}/Good.mkv`, { headers: { range: 'bytes=5000-6000' } });
    expect(badRange.status).toBe(200);
    expect(new Uint8Array(await badRange.arrayBuffer())).toEqual(content);

    const noHash = await fetch(`${base.replace(/\/files$/, '')}/announce?peer_id=x`);
    expect(noHash.status).toBe(200);
    const plainHash = await fetch(`${base.replace(/\/files$/, '')}/announce?info_hash=${'a'.repeat(20)}`);
    expect(plainHash.status).toBe(200);
  });

  test('answers any valid closed or open-ended byte range with 206 and Content-Range', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: content.length - 1 }),
        fc.option(fc.integer({ min: 0, max: content.length - 1 }), { nil: undefined }),
        async (a, b) => {
          const start = b === undefined ? a : Math.min(a, b);
          const end = b === undefined ? content.length - 1 : Math.max(a, b);
          const header = b === undefined ? `bytes=${start}-` : `bytes=${start}-${end}`;
          const res = await fetch(`${base}/Good.mkv`, { headers: { range: header } });
          expect([res.status, res.headers.get('content-range')]).toEqual([206, `bytes ${start}-${end}/${content.length}`]);
          expect(new Uint8Array(await res.arrayBuffer())).toEqual(content.subarray(start, end + 1));
        },
      ),
      { numRuns: 20 },
    );
  });

  test("answers gluetun's public-IP lookup in echoip's shape with the caller's address: the vpn e2e's exit IP", async () => {
    const res = await fetch(base.replace(/\/files$/, '/json'));
    expect([res.status, res.headers.get('content-type')]).toEqual([200, 'application/json']);
    expect(await res.json()).toEqual({ ip: '127.0.0.1', country: 'Testland' });
  });

  test('a file it does not hold is 404, and names are decoded', async () => {
    expect((await fetch(`${base}/Missing.mkv`)).status).toBe(404);
    expect((await fetch(`${base}/Good%2Emkv`)).status).toBe(200);
  });

  test('a stalled file never answers', async () => {
    await expect(fetch(`${base}/Stalled.mkv`, { signal: AbortSignal.timeout(30) })).rejects.toThrow();
  });

  test('a slow file trickles at its rate', async () => {
    sleeps.length = 0;
    const res = await fetch(`${base}/Slow.mkv`);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(content);
    expect(sleeps).toEqual([100, 100, 100, 100, 100]);
  });

  const announce = async (hash: string) => {
    // A client sends the 20 raw bytes of the hash, percent-encoded.
    const infoHash = [...Buffer.from(hash, 'hex')].map((byte) => `%${byte.toString(16).padStart(2, '0')}`).join('');
    const res = await fetch(`${base.replace(/\/files$/, '')}/announce?info_hash=${infoHash}&peer_id=x&port=6881&uploaded=0&downloaded=0&left=0`);
    return { status: res.status, body: Buffer.from(await res.arrayBuffer()) };
  };

  test('answers a tracker announce with a 30-second interval and no peers, so a client refreshes the torrent', async () => {
    const { status, body } = await announce('cd'.repeat(20));
    expect(status).toBe(200);
    expect(body.toString('latin1')).toBe('d8:completei1e10:incompletei0e8:intervali30e12:min intervali30e5:peers0:e');
    expect(seed.announces()).toBeGreaterThan(0);
  });

  test('for a torrent the seed peer holds, the peer is its one compact peer: the address the request came in on, and the peer port', async () => {
    const { body } = await announce(SEEDED);
    const text = body.toString('latin1');
    const at = text.indexOf('5:peers6:') + '5:peers6:'.length;
    expect([...body.subarray(at, at + 6)]).toEqual([127, 0, 0, 1, 6881 >> 8, 6881 & 0xff]);
  });
});
