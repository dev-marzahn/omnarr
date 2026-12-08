import { DEVICE_CODE_ALPHABET, DEVICE_CODE_LENGTH } from '@omnarr/contracts';

export function randomToken(bytes = 32): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return [...buf].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function randomUserCode(length = DEVICE_CODE_LENGTH): string {
  const alphabet = DEVICE_CODE_ALPHABET;
  const maxUnbiased = Math.floor(256 / alphabet.length) * alphabet.length;
  let out = '';
  while (out.length < length) {
    const buf = new Uint8Array(length * 2);
    crypto.getRandomValues(buf);
    for (const byte of buf) {
      if (byte >= maxUnbiased) continue;
      out += alphabet[byte % alphabet.length];
      if (out.length === length) break;
    }
  }
  return out;
}
