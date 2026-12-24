//   node scripts/pin-images.ts --version 0.1.0-p1 --digests digests.json
//
// digests.json: { "omnarr-backend": "sha256:…", "omnarr-worker": "sha256:…", "omnarr-web": "sha256:…" }
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { parseCompose, PROJECT_IMAGES, REGISTRY } from './check-ports.ts';

export function pinImages(compose: string, version: string, digests: Record<string, string>) {
  for (const name of Object.keys(digests)) if (!(PROJECT_IMAGES as readonly string[]).includes(name)) throw new Error(`unknown image ${name}`);
  let out = compose;
  for (const name of PROJECT_IMAGES) {
    const digest = digests[name];
    if (!digest) throw new Error(`no digest for ${name}`);
    if (!/^sha256:[0-9a-f]{64}$/.test(digest)) throw new Error(`${name}: ${digest} is not a sha256 digest`);
    const tag = new RegExp(`(?<=image:\\s*['"]?${REGISTRY.replaceAll('.', '\\.')}/${name}:)[^\\s'"]+`, 'g');
    if (!tag.test(out)) throw new Error(`compose.yml has no ${name} image`);
    out = out.replace(tag, () => `\${OMNARR_TAG:-${version}@${digest}}`);
  }
  const services = (parseCompose(out) as { services: Record<string, { image?: string }> }).services;
  const images = PROJECT_IMAGES.map((name) => {
    const reference = `${REGISTRY}/${name}:${version}@${digests[name]}`;
    if (!Object.values(services).some((service) => service.image === reference)) throw new Error(`${name} wasn't pinned`);
    return reference;
  });
  return { compose: out, images };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { version: { type: 'string' }, digests: { type: 'string' } } });
  if (!values.version || !values.digests) {
    console.error('Usage: node scripts/pin-images.ts --version <v> --digests <file>');
    process.exit(2);
  }
  const file = join(fileURLToPath(import.meta.url), '../../compose.yml');
  const digests = JSON.parse(readFileSync(values.digests, 'utf8')) as Record<string, string>;
  const { compose, images } = pinImages(readFileSync(file, 'utf8'), values.version, digests);
  writeFileSync(file, compose);
  console.log(JSON.stringify(images));
}
