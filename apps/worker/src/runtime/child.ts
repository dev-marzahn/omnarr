import { spawn } from 'node:child_process';

import { JobFailure } from './lease.ts';
import { withTimeout } from './timeout.ts';

export type CommandLine = { command: string; file: string; argv: string[] };

const NICE = 'nice';
const NICE_COMMAND_NOT_FOUND = 127;
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

const notInstalled = (command: string) => new JobFailure('pipelineError', `${command} is not installed in the worker.`);

export const commandLine = (command: string, args: readonly string[], nice = false): CommandLine =>
  nice ? { command, file: NICE, argv: ['-n', '10', command, ...args] } : { command, file: command, argv: [...args] };

export const startFailure = ({ file }: CommandLine, error: NodeJS.ErrnoException): Error => (error.code === 'ENOENT' ? notInstalled(file) : error);

export const missingUnderNice = ({ command, file }: CommandLine, exitCode: number | null): JobFailure | undefined =>
  file === NICE && exitCode === NICE_COMMAND_NOT_FOUND ? notInstalled(command) : undefined;

export type ChildOutput = { exitCode: number | null; timedOut: boolean; stdout: Buffer; stderr: string };
export type ChildOutputOptions = { signal: AbortSignal; timeoutMs: number; nice?: boolean };

export async function childOutput(command: string, args: readonly string[], { signal, timeoutMs, nice }: ChildOutputOptions): Promise<ChildOutput> {
  signal.throwIfAborted();
  const line = commandLine(command, args, nice);
  return await withTimeout(
    signal,
    timeoutMs,
    (combined, timeout) =>
      new Promise((resolve, reject) => {
        const child = spawn(line.file, line.argv, { signal: combined, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'pipe'] });
        const stdout: Buffer[] = [];
        const stderr: Buffer[] = [];
        let bytes = 0;
        const keepIn = (chunks: Buffer[]) => (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > MAX_OUTPUT_BYTES) child.kill('SIGKILL');
          else chunks.push(chunk);
        };
        child.stdout.on('data', keepIn(stdout));
        child.stderr.on('data', keepIn(stderr));
        const settle = (exitCode: number | null) => {
          const missing = missingUnderNice(line, exitCode);
          if (signal.aborted) reject(signal.reason);
          else if (missing) reject(missing);
          else resolve({ exitCode, timedOut: timeout.aborted, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() });
        };
        child.on('error', (error) => {
          if (!combined.aborted) reject(startFailure(line, error));
        });
        child.on('close', settle);
      }),
  );
}
