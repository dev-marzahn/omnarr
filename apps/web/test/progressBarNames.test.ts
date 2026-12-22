import { UnitDownload } from '@omnarr/contracts';
import { expect, test } from 'vite-plus/test';

import { downloadLine, seedingLine } from '../lib/downloads';
import { progressName } from '../lib/progressName';
import { vueFiles } from './vueFiles';

const openingTags = (component: string): { name: string; tag: string }[] => {
  const openingTag = new RegExp(`<${component}\\b(?:"[^"]*"|[^">])*>`, 'g');
  return vueFiles().flatMap(({ name, source }) => [...source.matchAll(openingTag)].map(([tag]) => ({ name, tag })));
};

const nameOf = ({ stage, line }: { stage: string; line: string }): string => progressName(stage, line);
const downloadName = (download: Omit<UnitDownload, 'grabId'>): string => nameOf(downloadLine(UnitDownload.parse({ grabId: 'g1', ...download })));

test('every progress bar is named on the element a screen reader reads, not the one around it', () => {
  const bars = openingTags('UProgress');
  expect(bars.length).toBeGreaterThan(5);
  expect(bars.filter(({ tag }) => !tag.includes(':get-value-label=') || tag.includes('aria-label'))).toEqual([]);
});

test('every DownloadProgress is given the name of its bar', () => {
  const callers = openingTags('DownloadProgress');
  expect(callers.length).toBeGreaterThan(5);
  expect(callers.filter(({ tag }) => !tag.includes(':name='))).toEqual([]);
});

test('a queued download says that it is queued once, with its client', () => {
  expect(downloadName({ protocol: 'usenet', stage: 'queued', fraction: 0, totalBytes: 11_000_000 })).toBe('Queued in NZBGet · 11 MB');
  expect(downloadName({ protocol: 'torrent', stage: 'queued', fraction: 0, totalBytes: 11_000_000 })).toBe('Queued in qBittorrent · 11 MB');
});

test('a waiting, a running and a seeding download say their stage, then their progress', () => {
  expect(downloadName({ protocol: 'usenet', stage: 'queued' })).toBe('Queued · Waiting for NZBGet…');
  expect(downloadName({ protocol: 'usenet', stage: 'downloading', fraction: 0.43, doneBytes: 900_000_000, totalBytes: 2_100_000_000 })).toBe(
    'Downloading · 0.9 of 2.1 GB',
  );
  expect(nameOf(seedingLine({ ratio: 0.8, goal: { ratio: 2 }, fraction: 0.4 }))).toBe('Seeding · ratio 0.8 of 2.0');
});
