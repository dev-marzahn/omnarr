import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, stripVTControlCharacters } from 'node:util';

import { XMLParser } from 'fast-xml-parser';

export type JobFailureReport = {
  job: string;
  tests: string[];
};

const junitParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  isArray: (tagName) => tagName === 'testsuite' || tagName === 'testcase',
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) throw new Error('expected JSON array of strings');
  const items: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') throw new Error(`expected string entry, got ${JSON.stringify(item)}`);
    items.push(item);
  }
  return items;
}

function parseJobFailureReport(raw: unknown): JobFailureReport {
  if (!isRecord(raw) || typeof raw.job !== 'string') {
    throw new Error(`invalid failure report: ${JSON.stringify(raw)}`);
  }
  return {
    job: raw.job,
    tests: parseStringArray(raw.tests),
  };
}

function collectTestSuites(node: unknown, out: Record<string, unknown>[]): void {
  if (!isRecord(node)) return;
  if (Array.isArray(node.testsuite)) {
    for (const suite of node.testsuite) {
      if (isRecord(suite)) {
        out.push(suite);
        collectTestSuites(suite, out);
      }
    }
  }
  if (isRecord(node.testsuites)) {
    collectTestSuites(node.testsuites, out);
  }
}

export function parseJunitXml(xml: string): string[] {
  const parsed: unknown = junitParser.parse(xml);
  const suites: Record<string, unknown>[] = [];
  collectTestSuites(parsed, suites);

  const failed: string[] = [];
  const seen = new Set<string>();
  for (const suite of suites) {
    if (!Array.isArray(suite.testcase)) continue;
    for (const testCase of suite.testcase) {
      if (!isRecord(testCase)) continue;
      if (testCase.failure === undefined && testCase.error === undefined) continue;
      const classname = typeof testCase['@_classname'] === 'string' ? testCase['@_classname'].trim() : '';
      const name = typeof testCase['@_name'] === 'string' ? testCase['@_name'].trim() : '';
      const label = classname && name && !name.startsWith(classname) ? `${classname} > ${name}` : name || classname;
      if (label && !seen.has(label)) {
        seen.add(label);
        failed.push(label);
      }
    }
  }
  return failed;
}

export function parseJunitDir(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const failed: string[] = [];
  const seen = new Set<string>();
  for (const entry of readdirSync(dir).sort()) {
    if (!entry.endsWith('.xml')) continue;
    const xml = readFileSync(join(dir, entry), 'utf8');
    for (const test of parseJunitXml(xml)) {
      if (!seen.has(test)) {
        seen.add(test);
        failed.push(test);
      }
    }
  }
  return failed;
}

export function parseFailingTests(rawLog: string): string[] {
  const lines = stripVTControlCharacters(rawLog).split(/\r?\n/);
  const detailed: string[] = [];
  const fileLevel: string[] = [];
  const seen = new Set<string>();

  const pushUnique = (target: string[], name: string) => {
    const trimmed = name.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      target.push(trimmed);
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    const vitestCross = /^[×✗]\s+(.+?)(?:\s+\d+(?:\.\d+)?m?s)?$/.exec(line);
    if (vitestCross) {
      pushUnique(detailed, vitestCross[1]!);
      continue;
    }
    const gradleFailed = /^([A-Za-z0-9_.$]+\s+>\s+.+?)\s+FAILED$/.exec(line);
    if (gradleFailed) {
      pushUnique(detailed, gradleFailed[1]!);
      continue;
    }
    const vitestFailHeader = /^FAIL\s+(.+?)(?:\s+\[.*?\])?$/.exec(line);
    if (vitestFailHeader) {
      pushUnique(fileLevel, vitestFailHeader[1]!);
    }
  }

  return detailed.length > 0 ? detailed : fileLevel;
}

export function formatFailureSummary(reports: readonly JobFailureReport[]): string {
  if (reports.length === 0) return '';
  const merged = new Map<string, string[]>();
  for (const report of reports) {
    const existing = merged.get(report.job) ?? [];
    for (const test of report.tests) {
      if (!existing.includes(test)) existing.push(test);
    }
    merged.set(report.job, existing);
  }
  const lines: string[] = ['## Nightly failures', ''];
  for (const [job, tests] of [...merged.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    lines.push(`### ${job}`);
    if (tests.length === 0) {
      lines.push('- Job failed before individual test names were reported (see job log)');
    } else {
      for (const test of tests) lines.push(`- \`${test}\``);
    }
    lines.push('');
  }
  return lines.join('\n');
}

function runParse(args: string[]): void {
  const { values } = parseArgs({
    args,
    options: {
      job: { type: 'string' },
      'junit-dir': { type: 'string' },
      log: { type: 'string' },
      out: { type: 'string' },
    },
  });
  if (!values.job || !values.out) {
    console.error('Usage: ci-failures.ts parse --job <name> --out <path> [--junit-dir <dir>] [--log <path>]');
    process.exit(2);
  }
  const junitTests = values['junit-dir'] ? parseJunitDir(values['junit-dir']) : [];
  const logText = values.log && existsSync(values.log) ? readFileSync(values.log, 'utf8') : '';
  const tests = junitTests.length > 0 ? junitTests : parseFailingTests(logText);
  const report: JobFailureReport = { job: values.job, tests };
  writeFileSync(values.out, JSON.stringify(report, null, 2));
}

function runFormatSummary(args: string[]): void {
  const { values } = parseArgs({
    args,
    options: {
      dir: { type: 'string' },
      'failed-jobs': { type: 'string' },
      summary: { type: 'string' },
    },
  });
  const reports: JobFailureReport[] = [];
  if (values.dir && existsSync(values.dir)) {
    for (const entry of readdirSync(values.dir)) {
      if (!entry.endsWith('.json')) continue;
      reports.push(parseJobFailureReport(JSON.parse(readFileSync(join(values.dir, entry), 'utf8'))));
    }
  }
  if (values['failed-jobs']) {
    const jobs = parseStringArray(JSON.parse(values['failed-jobs']));
    for (const job of jobs) {
      if (!reports.some((r) => r.job === job)) reports.push({ job, tests: [] });
    }
  }
  const markdown = formatFailureSummary(reports);
  if (!markdown) return;
  if (values.summary) {
    appendFileSync(values.summary, `${markdown}\n`);
  } else {
    console.log(markdown);
  }
}

const COMMANDS: Record<string, (args: string[]) => void> = {
  parse: runParse,
  'format-summary': runFormatSummary,
};

function runCli(argv: string[]): void {
  const [command, ...rest] = argv;
  const handler = command ? COMMANDS[command] : undefined;
  if (!handler) {
    console.error(`Unknown command: ${command ?? '(none)'}`);
    process.exit(2);
  }
  handler(rest);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runCli(process.argv.slice(2));
}
