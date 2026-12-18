import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vite-plus/test';

describe('compose.vpn.merged.yml', () => {
  test('is what `docker compose -f compose.yml -f compose.vpn.yml config` resolves to', () => {
    const repoRoot = join(fileURLToPath(import.meta.url), '../..');
    const resolveConfig = (...files: string[]) => {
      const result = spawnSync(
        'docker',
        [
          'compose',
          '--project-directory',
          repoRoot,
          ...files.flatMap((file) => ['-f', join(repoRoot, file)]),
          'config',
          '--no-interpolate',
          '--format',
          'json',
        ],
        {
          encoding: 'utf8',
          env: { ...process.env, COMPOSE_FILE: '', COMPOSE_PROFILES: '' },
        },
      );
      expect(result.status).toBe(0);
      expect(result.stderr).toBe('');
      const project = JSON.parse(result.stdout) as { services: Record<string, { environment?: Record<string, string> | string[] }> };
      for (const service of Object.values(project.services)) {
        if (Array.isArray(service.environment)) {
          service.environment = Object.fromEntries(service.environment.map((entry) => entry.split(/=(.*)/s, 2)));
        }
      }
      return project;
    };
    expect(resolveConfig('compose.vpn.merged.yml')).toEqual(resolveConfig('compose.yml', 'compose.vpn.yml'));
  });
});
