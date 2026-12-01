import { createReadStream } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname } from 'node:path';
import { pipeline } from 'node:stream/promises';

import { type StreamKind, verifyStreamToken } from '@omnarr/contracts/stream';
import { trustedWebOrigin, type WebOriginSettings } from '@omnarr/contracts/webOrigin';

import { rangeRequest } from './range.ts';
import { servedFile } from './servedFile.ts';
import type { Subtitles } from './webVtt.ts';

export type StreamServiceOptions = {
  secret: string;
  servedRoots: readonly string[];
  web: WebOriginSettings;
  subtitles: Subtitles;
  now?: () => number;
};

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
  response.setHeader('Access-Control-Expose-Headers', 'Accept-Ranges, Content-Length, Content-Range');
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

async function sendSubtitle(response: ServerResponse, vtt: Buffer | undefined): Promise<void> {
  if (!vtt) return finish(response, 404);
  response.writeHead(200, { 'Cache-Control': 'private', 'Content-Type': 'text/vtt; charset=utf-8', 'Content-Length': String(vtt.length) }).end(vtt);
}

export function streamService({ secret, servedRoots, web, subtitles, now = Date.now }: StreamServiceOptions): Handler {
  return async (request, response) => {
    const { pathname } = new URL(request.url ?? '/', 'http://stream');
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
    if (claims.kind === 'file') return sendFile(request, response, file.path, file.size);
    return sendSubtitle(response, await subtitles(file, claims.track));
  };
}
