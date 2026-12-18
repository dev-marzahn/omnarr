import { readFileSync } from 'node:fs';

import { expect, it } from 'vite-plus/test';

it('release notes skip version commits but keep pull requests starting with Release', () => {
  const config = readFileSync(new URL('../cliff.toml', import.meta.url), 'utf8');
  const pattern = config.match(/message\s*=\s*'([^']+)'\s*,\s*skip\s*=\s*true/)?.[1];
  if (!pattern) throw new Error('Missing release skip rule in cliff.toml');
  const skip = new RegExp(pattern);
  expect('Release 4K streams (#35)').not.toMatch(skip);
  expect('Release 100.0.3').toMatch(skip);
  expect('Pin release 100.0.3-p1').toMatch(skip);
  expect('Release 100.0.3-rc.2').toMatch(skip);
});
