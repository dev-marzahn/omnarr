import { z } from 'zod';

export const STREAM_TOKEN_LIFETIME_MS = 6 * 60 * 60 * 1000;

const claimsBase = {
  viewerId: z.string().min(1),
  path: z.string().startsWith('/'),
  exp: z.number().int().positive(),
};

const FileClaims = z.object({ ...claimsBase, kind: z.literal('file'), audio: z.number().int().nonnegative().optional() }).strict();
const SubtitleClaims = z.object({ ...claimsBase, kind: z.literal('subtitle'), track: z.number().int().nonnegative().optional() }).strict();

export const StreamClaims = z.discriminatedUnion('kind', [FileClaims, SubtitleClaims]);
export type StreamClaims = z.infer<typeof StreamClaims>;
export type StreamKind = StreamClaims['kind'];
export const StreamTarget = z.discriminatedUnion('kind', [FileClaims.omit({ exp: true }), SubtitleClaims.omit({ exp: true })]);
export type StreamTarget = z.infer<typeof StreamTarget>;

export const streamPath = (kind: StreamKind, token: string): string => `/v1/${kind}/${token}`;

export const REMUX_START_PARAM = 't';
export const REMUX_START_HEADER = 'Remux-Start-Seconds';

const encoder = new TextEncoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromCanonicalBase64Url(text: string): Uint8Array<ArrayBuffer> | undefined {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return undefined;
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (char) => char.charCodeAt(0));
  } catch {
    return undefined;
  }
  return toBase64Url(bytes) === text ? bytes : undefined;
}

function hmacKey(secret: string): Promise<CryptoKey> {
  if (!secret) throw new Error('The stream signing secret is empty');
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

export async function signStreamToken(claims: StreamClaims, secret: string): Promise<string> {
  const payload = toBase64Url(encoder.encode(JSON.stringify(StreamClaims.parse(claims))));
  const signature = await crypto.subtle.sign('HMAC', await hmacKey(secret), encoder.encode(payload));
  return `${payload}.${toBase64Url(new Uint8Array(signature))}`;
}

function decodeClaims(payload: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payload));
  } catch {
    return undefined;
  }
}

export async function verifyStreamToken(token: string, secret: string, now: number): Promise<StreamClaims | undefined> {
  const parts = token.split('.');
  if (parts.length !== 2) return undefined;
  const [payloadText, signatureText] = parts as [string, string];
  const payload = fromCanonicalBase64Url(payloadText);
  const signature = fromCanonicalBase64Url(signatureText);
  if (!payload || !signature) return undefined;
  if (!(await crypto.subtle.verify('HMAC', await hmacKey(secret), signature, encoder.encode(payloadText)))) return undefined;
  const claims = StreamClaims.safeParse(decodeClaims(payload));
  return claims.success && claims.data.exp > now ? claims.data : undefined;
}
