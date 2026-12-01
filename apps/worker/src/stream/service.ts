import type { ChildProcess } from 'node:child_process';
import { createReadStream } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname } from 'node:path';
import { pipeline } from 'node:stream/promises';

import { REMUX_START_HEADER, REMUX_START_PARAM, type StreamKind, verifyStreamToken } from '@omnarr/contracts/stream';
import { trustedWebOrigin, type WebOriginSettings } from '@omnarr/contracts/webOrigin';

import { rangeRequest } from './range.ts';
import { MAX_REMUX_STREAMS, MAX_START_PROBES, type Remux, type Slots, slots } from './remux.ts';
import { servedFile } from './servedFile.ts';
import type { Subtitles } from './webVtt.ts';

export type StreamServiceOptions = {
  secret: string;
  servedRoots: readonly string[];
  web: WebOriginSettings;
  subtitles: Subtitles;
  remux: Remux;
  now?: () => number;
};

type RemuxedFile = { path: string; audio: number; at: number };

type Handler = (request: IncomingMessage, response: ServerResponse) => Promise<void>;

const ROUTE = /^\/v1\/(file|subtitle)\/([^/]*)$/;
const ROUTE_METHODS: Record<StreamKind, string[]> = { file: ['GET', 'HEAD', 'OPTIONS'], subtitle: ['GET', 'OPTIONS'] };
const isStreamKind = (value: string | undefined): value is StreamKind => value !== undefined && Object.hasOwn(ROUTE_METHODS, value);

const VIDEO_TYPES: Record<string, string> = {
  '.mkv': 'video/x-matroska',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.ts': 'video/mp2t',
  '.m2ts': 'video/mp2t',
  '.avi': 'video/x-msvideo',
};

function finish(response: ServerResponse, status: number, headers: Record<string, string> = {}): void {
  response.writeHead(status, headers).end();
}

function allowWebOrigin(request: IncomingMessage, response: ServerResponse, web: WebOriginSettings): void {
  response.setHeader('Vary', 'Origin');
  const origin = trustedWebOrigin(request.headers.origin, web);
  if (!origin) return;
  response.setHeader('Access-Control-Allow-Origin', origin);
  response.setHeader('Access-Control-Expose-Headers', `Accept-Ranges, Content-Length, Content-Range, ${REMUX_START_HEADER}`);
}

async function sendFile(request: IncomingMessage, response: ServerResponse, path: string, size: number): Promise<void> {
  const range = rangeRequest(request.headers.range, size);
  const headers = {
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private',
    'Content-Type': VIDEO_TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream',
  };
  if (range.kind === 'unsatisfiable') return finish(response, 416, { ...headers, 'Content-Range': `bytes */${size}` });
  const { start, end } = range.kind === 'part' ? range.range : { start: 0, end: size - 1 };
  response.writeHead(range.kind === 'part' ? 206 : 200, {
    ...headers,
    'Content-Length': String(end - start + 1),
    ...(range.kind === 'part' ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
  });
  if (request.method === 'HEAD' || size === 0) return void response.end();
  await pipeline(createReadStream(path, { start, end }), response).catch(() => response.destroy());
}

function remuxStartOf(url: URL): number {
  const at = Number(url.searchParams.get(REMUX_START_PARAM) ?? 0);
  return Number.isFinite(at) && at > 0 ? at : 0;
}

type RemuxSlots = { streams: Slots; probes: Slots };

const REMUX_HEADERS = { 'Cache-Control': 'private', 'Content-Type': 'video/mp4' };

function slotUntilClosed(response: ServerResponse, pool: Slots): boolean {
  const release = pool.take();
  if (!release) return false;
  response.once('close', release);
  return true;
}

const spawned = (child: ChildProcess) =>
  new Promise<boolean>((resolve) => {
    child.once('spawn', () => resolve(true));
    child.once('error', () => resolve(false));
  });

async function sendRemuxStart(response: ServerResponse, remux: Remux, file: RemuxedFile): Promise<void> {
  const probe = new AbortController();
  response.once('close', () => probe.abort());
  const start = await remux.startSeconds(file.path, file.at, probe.signal);
  if (probe.signal.aborted) return;
  return start === undefined ? finish(response, 422) : finish(response, 200, { ...REMUX_HEADERS, [REMUX_START_HEADER]: String(start) });
}

async function sendRemuxStream(response: ServerResponse, remux: Remux, file: RemuxedFile): Promise<void> {
  const ffmpeg = remux.stream(file.path, file.audio, file.at);
  response.once('close', () => void ffmpeg.kill('SIGKILL'));
  if (!(await spawned(ffmpeg)) || !ffmpeg.stdout) return finish(response, 500);
  ffmpeg.on('error', () => response.destroy());
  response.writeHead(200, REMUX_HEADERS);
  await pipeline(ffmpeg.stdout, response).catch(() => response.destroy());
}

function sendRemux(request: IncomingMessage, response: ServerResponse, remux: Remux, pools: RemuxSlots, file: RemuxedFile): Promise<void> | void {
  const probing = request.method === 'HEAD';
  if (!slotUntilClosed(response, probing ? pools.probes : pools.streams)) return finish(response, 503, { 'Retry-After': '1' });
  return probing ? sendRemuxStart(response, remux, file) : sendRemuxStream(response, remux, file);
}

async function sendSubtitle(response: ServerResponse, vtt: Buffer | undefined): Promise<void> {
  if (!vtt) return finish(response, 404);
  response.writeHead(200, { 'Cache-Control': 'private', 'Content-Type': 'text/vtt; charset=utf-8', 'Content-Length': String(vtt.length) }).end(vtt);
}

export function streamService({ secret, servedRoots, web, subtitles, remux, now = Date.now }: StreamServiceOptions): Handler {
  const remuxSlots: RemuxSlots = { streams: slots(MAX_REMUX_STREAMS), probes: slots(MAX_START_PROBES) };
  return async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://stream');
    const { pathname } = url;
    if (pathname === '/health') return finish(response, request.method === 'GET' || request.method === 'HEAD' ? 200 : 405);
    const route = ROUTE.exec(pathname);
    const kind = route?.[1];
    if (!route || !isStreamKind(kind)) return finish(response, 404);
    const methods = ROUTE_METHODS[kind];
    allowWebOrigin(request, response, web);
    if (request.method === 'OPTIONS')
      return finish(response, 204, { 'Access-Control-Allow-Methods': methods.join(', '), 'Access-Control-Allow-Headers': 'Range' });
    if (!methods.includes(request.method ?? '')) return finish(response, 405, { Allow: methods.join(', ') });

    const claims = await verifyStreamToken(route[2] ?? '', secret, now());
    if (!claims || claims.kind !== kind) return finish(response, 403);
    const file = await servedFile(claims.path, servedRoots);
    if (file.kind === 'outside') return finish(response, 403);
    if (file.kind === 'missing') return finish(response, 404);
    if (claims.kind === 'file' && claims.audio !== undefined)
      return sendRemux(request, response, remux, remuxSlots, { path: file.path, audio: claims.audio, at: remuxStartOf(url) });
    if (claims.kind === 'file') return sendFile(request, response, file.path, file.size);
    return sendSubtitle(response, await subtitles(file, claims.track));
  };
}
