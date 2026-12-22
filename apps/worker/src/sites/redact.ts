import { type IndexerFailure, SITE_MESSAGE_MAX_LENGTH } from '@omnarr/contracts';

import { encodeText } from './encoding.ts';

const HIDDEN = '•••';
const AMPERSAND = '&(?:amp;)*';
const SPACE = String.raw`(?:\s|\+|%20|%09|%0D|%0A|${AMPERSAND}(?:nbsp|#0*32|#x0*20);)+`;
const ENTITY_NAMES: Record<string, string> = { '<': 'lt', '>': 'gt', '"': 'quot', "'": 'apos' };

const percentEncoded = (char: string, encoding: string | undefined) =>
  [...encodeText(char, encoding)].map((byte) => `%${byte.toString(16).padStart(2, '0')}`).join('');

function spellingsOf(char: string, encoding: string | undefined): string {
  const code = char.codePointAt(0)!;
  const name = ENTITY_NAMES[char];
  const spellings = [
    ...(char === '&' ? ['&(?:amp;)+'] : []),
    ...(name ? [`${AMPERSAND}${name};`] : []),
    `${AMPERSAND}#0*${code};`,
    `${AMPERSAND}#x0*${code.toString(16)};`,
    percentEncoded(char, 'utf-8'),
    percentEncoded(char, encoding),
    `\\u{${code.toString(16)}}`,
  ];
  return `(?:${[...new Set(spellings)].join('|')})`;
}

const spelledOut = (secret: string, encoding: string | undefined) =>
  secret
    .split(/\s+/)
    .map((word) => Array.from(word, (char) => spellingsOf(char, encoding)).join(''))
    .join(SPACE);

function redactorOf(secrets: readonly string[], encoding: string | undefined): (text: string) => string {
  const longestFirst = secrets
    .map((secret) => secret.trim())
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  if (!longestFirst.length) return (text) => text;
  const anySecret = new RegExp(longestFirst.map((secret) => spelledOut(secret, encoding)).join('|'), 'giu');
  return (text) => text.replace(anySecret, HIDDEN);
}

function fitted(message: string): string {
  const line = message.replace(/\s+/g, ' ').trim();
  if (line.length <= SITE_MESSAGE_MAX_LENGTH) return line;
  return `${line.slice(0, SITE_MESSAGE_MAX_LENGTH - 1).replace(/[\uD800-\uDBFF]$/, '')}…`;
}

export function redactFailure(failure: IndexerFailure, secrets: readonly string[], encoding: string | undefined): IndexerFailure {
  const redact = redactorOf(secrets, encoding);
  const { siteMessage = '', redirectHost, ...rest } = failure;
  const message = fitted(redact(siteMessage));
  return {
    ...rest,
    host: redact(rest.host),
    path: redact(rest.path),
    ...(redirectHost === undefined ? {} : { redirectHost: redact(redirectHost) }),
    ...(message ? { siteMessage: message } : {}),
  };
}
