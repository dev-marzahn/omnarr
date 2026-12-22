import { describe, expect, test } from 'vite-plus/test';

import { JobResult } from '../src/jobs.ts';

const intro = { startSeconds: 0, endSeconds: 90, source: 'fingerprint' };
const credits = { startSeconds: 1300, endSeconds: 1390.5, source: 'chapters' };

const reported = (markers: unknown) => JobResult.safeParse({ class: 'markers', files: [{ fileId: 'f1', markers }] }).success;

describe("the markers a worker's report may carry", () => {
  test.each([{ intro, credits }, { intro }, { credits }, {}])('%j is taken', (markers) => {
    expect(reported(markers)).toBe(true);
  });

  test.each([
    ['one that ends where it starts', { startSeconds: 90, endSeconds: 90 }],
    ['one that ends before it starts', { startSeconds: 90, endSeconds: 30 }],
    ['one that starts before the file does', { startSeconds: -1, endSeconds: 30 }],
    ['one with no source', { source: undefined }],
  ])('%s is refused, as an intro and as credits', (_why, fields) => {
    expect(reported({ intro: { ...intro, ...fields } })).toBe(false);
    expect(reported({ credits: { ...credits, ...fields } })).toBe(false);
  });
});
