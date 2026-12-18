import { describe, expect, it } from 'vite-plus/test';

import { formatFailureSummary, parseFailingTests, parseJunitXml } from './ci-failures.ts';

describe('parseJunitXml', () => {
  it('extracts failed and errored testcases from Gradle testsuite XML', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<testsuite name="dev.marzahn.omnarr.tv.AuthTest" tests="3" failures="1" errors="1">
  <testcase name="accepts valid code" classname="dev.marzahn.omnarr.tv.AuthTest" time="0.01"/>
  <testcase name="rejects expired code" classname="dev.marzahn.omnarr.tv.AuthTest" time="0.02">
    <failure message="expected 401">stack</failure>
  </testcase>
  <testcase name="handles offline server" classname="dev.marzahn.omnarr.tv.AuthTest" time="0.03">
    <error message="timeout">stack</error>
  </testcase>
</testsuite>`;
    expect(parseJunitXml(xml)).toEqual(['dev.marzahn.omnarr.tv.AuthTest > rejects expired code', 'dev.marzahn.omnarr.tv.AuthTest > handles offline server']);
  });

  it('extracts failed testcases from Vitest testsuites XML', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites tests="2" failures="1">
  <testsuite name="test/media.test.ts" tests="2" failures="1">
    <testcase classname="test/media.test.ts" name="media > probes mkv" time="0.1"/>
    <testcase classname="test/media.test.ts" name="media > unpacks rar" time="0.2">
      <failure message="unar exited 1">trace</failure>
    </testcase>
  </testsuite>
</testsuites>`;
    expect(parseJunitXml(xml)).toEqual(['test/media.test.ts > media > unpacks rar']);
  });
});

describe('parseFailingTests and formatFailureSummary', () => {
  it('extracts failing test names from Vitest verbose output with ANSI codes', () => {
    const log = [
      '\u001b[32m ✓\u001b[39m e2e/install.e2e.ts > install > starts healthy 412ms',
      '\u001b[31m ×\u001b[39m e2e/install.e2e.ts > install > creates admin account 1203ms',
      '\u001b[31m ×\u001b[39m e2e/install.e2e.ts > install > saves indexer 98ms',
      ' FAIL  e2e/install.e2e.ts [ e2e/install.e2e.ts ]',
    ].join('\n');
    expect(parseFailingTests(log)).toEqual(['e2e/install.e2e.ts > install > creates admin account', 'e2e/install.e2e.ts > install > saves indexer']);
  });

  it('falls back to FAIL file headers when individual test lines are absent', () => {
    const log = [' FAIL  e2e/vpn.e2e.ts [ e2e/vpn.e2e.ts ]', 'Error: beforeAll hook timed out'].join('\n');
    expect(parseFailingTests(log)).toEqual(['e2e/vpn.e2e.ts']);
  });

  it('extracts failing test names from Gradle unit test output', () => {
    const log = ['dev.marzahn.omnarr.tv.AuthTest > accepts valid code PASSED', 'dev.marzahn.omnarr.tv.AuthTest > rejects expired code FAILED'].join('\n');
    expect(parseFailingTests(log)).toEqual(['dev.marzahn.omnarr.tv.AuthTest > rejects expired code']);
  });

  it('formats a readable markdown summary naming each failing job and test', () => {
    const summary = formatFailureSummary([
      { job: 'End-to-end (vpn)', tests: ['e2e/vpn.e2e.ts > vpn > kill switch blocks traffic'] },
      { job: 'Deploy and worker handshake', tests: [] },
    ]);
    expect(summary).toContain('## Nightly failures');
    expect(summary).toContain('### End-to-end (vpn)');
    expect(summary).toContain('- `e2e/vpn.e2e.ts > vpn > kill switch blocks traffic`');
    expect(summary).toContain('### Deploy and worker handshake');
  });
});
