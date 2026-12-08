import { DEVICE_NAME_MAX_LENGTH } from '@omnarr/contracts';
import { describe, expect, test } from 'vite-plus/test';

import { approveErrorText, canPickViewer, initialLinkCode, initialTvName, isCompleteCode, lookupStatusText, selectedViewerFor } from '../lib/link';

describe('link page helpers', () => {
  test('formats an initial 8-character code from the query string and ignores non-strings', () => {
    expect(initialLinkCode('kdrw7hxp')).toBe('KDRW-7HXP');
    expect(initialLinkCode('  kd-rw7hxp ')).toBe('KDRW-7HXP');
    expect(initialLinkCode(undefined)).toBe('');
    expect(initialLinkCode(['kdrw7hxp'])).toBe('');
  });

  test('recognizes a complete normalized 8-character code regardless of punctuation or case', () => {
    expect(isCompleteCode('kdrw-7hxp')).toBe(true);
    expect(isCompleteCode('KDRW7HXP')).toBe(true);
    expect(isCompleteCode('KDRW-7HX')).toBe(false);
    expect(isCompleteCode('KDRW-7HXPP')).toBe(false);
  });

  test('prefills TV name from model capped at max length and shows viewer picker only for multiple viewers', () => {
    const single = {
      status: 'pending' as const,
      code: 'KDRW-7HXP',
      expiresAt: 1000,
      isFirstViewer: true,
      deviceName: null,
      deviceKind: 'Fire TV',
      deviceModel: 'Fire TV Stick 4K',
      viewers: [{ id: 'v1', username: 'Mara', role: 'viewer' as const }],
      defaultViewerId: 'v1',
    };
    const multi = {
      ...single,
      deviceModel: 'X'.repeat(DEVICE_NAME_MAX_LENGTH + 10),
      viewers: [
        { id: 'a1', username: 'Leon', role: 'admin' as const },
        { id: 'v1', username: 'Mara', role: 'viewer' as const },
      ],
      defaultViewerId: 'a1',
    };
    expect(canPickViewer(single)).toBe(false);
    expect(canPickViewer(multi)).toBe(true);
    expect(initialTvName(single)).toBe('Fire TV Stick 4K');
    expect(initialTvName(multi)).toHaveLength(DEVICE_NAME_MAX_LENGTH);
    expect(selectedViewerFor(multi, undefined)).toBe('a1');
    expect(selectedViewerFor(multi, 'v1')).toBe('v1');
    expect(selectedViewerFor(multi, 'gone')).toBe('a1');
  });

  test('maps inactive lookup statuses and approval errors to the journey copy', () => {
    expect(lookupStatusText('notFound')).toBe('No TV is showing this code. Check it and try again.');
    expect(lookupStatusText('expired')).toBe('This code has expired. Enter the one the TV shows now.');
    expect(lookupStatusText('used')).toBe('This code was already used.');
    expect(lookupStatusText('rateLimited')).toBe('Too many tries. Wait a minute and try again.');
    expect(approveErrorText('forbidden')).toMatch(/Admin/);
    expect(approveErrorText('nameTooLong')).toMatch(/40/);
    expect(approveErrorText('rateLimited')).toBe('Too many tries. Wait a minute and try again.');
  });
});
