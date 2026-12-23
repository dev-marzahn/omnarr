import { spawnSync } from 'node:child_process';

export function run(command: string, args: string[], { cwd, env }: { cwd: string; env?: NodeJS.ProcessEnv }): void {
  const { status, error } = spawnSync(command, args, { cwd, env: { ...process.env, ...env }, stdio: 'inherit' });
  if (error) throw error;
  if (status !== 0) throw new Error(`Failed in ${cwd}: ${command} ${args.join(' ')}`);
}
