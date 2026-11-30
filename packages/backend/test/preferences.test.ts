import { noPreferences, type ViewerPreferences } from '@omnarr/contracts';
import { beforeEach, describe, expect, test } from 'vite-plus/test';

import { api } from '../convex/_generated/api';
import { asAdmin, setup, signedIn, type Backend } from './setup';

const JAPANESE_WITH_ENGLISH: ViewerPreferences = { audioLanguages: ['ja', 'en'], subtitleLanguages: ['en'], showSubtitles: 'always' };

let t: Backend;
let mara: Awaited<ReturnType<typeof signedIn>>;
let kim: Awaited<ReturnType<typeof signedIn>>;

const preferenceRows = () => t.run((ctx) => ctx.db.query('viewerPreferences').collect());

beforeEach(async () => {
  t = setup();
  mara = await signedIn(t, 'viewer', 'mara');
  kim = await signedIn(t, 'viewer', 'kim');
});

describe('Playback languages', () => {
  test('a Viewer with none set gets the file defaults', async () => {
    expect(await mara.as.query(api.api.preferences.get, {})).toEqual(noPreferences());
  });

  test("a Viewer saves their own languages and never sees or changes another's", async () => {
    await mara.as.mutation(api.api.preferences.save, JAPANESE_WITH_ENGLISH);
    expect(await mara.as.query(api.api.preferences.get, {})).toEqual(JAPANESE_WITH_ENGLISH);
    expect(await kim.as.query(api.api.preferences.get, {})).toEqual(noPreferences());

    await kim.as.mutation(api.api.preferences.save, { ...noPreferences(), subtitleLanguages: ['de'] });
    expect(await mara.as.query(api.api.preferences.get, {})).toEqual(JAPANESE_WITH_ENGLISH);
  });

  test('saving again replaces the languages in one row', async () => {
    await mara.as.mutation(api.api.preferences.save, JAPANESE_WITH_ENGLISH);
    await mara.as.mutation(api.api.preferences.save, { audioLanguages: ['en'], subtitleLanguages: [], showSubtitles: 'never' });
    expect(await mara.as.query(api.api.preferences.get, {})).toEqual({ audioLanguages: ['en'], subtitleLanguages: [], showSubtitles: 'never' });
    expect(await preferenceRows()).toHaveLength(1);
  });

  test('the Admin has their own languages too', async () => {
    const admin = await asAdmin(t);
    await admin.mutation(api.api.preferences.save, JAPANESE_WITH_ENGLISH);
    expect(await admin.query(api.api.preferences.get, {})).toEqual(JAPANESE_WITH_ENGLISH);
  });

  test('a list naming a language twice is refused', async () => {
    await expect(mara.as.mutation(api.api.preferences.save, { ...noPreferences(), audioLanguages: ['ja', 'ja'] })).rejects.toThrow(/listed once/);
  });

  test('a caller with no session is turned away', async () => {
    await expect(t.query(api.api.preferences.get, {})).rejects.toThrow(/unauthorized/);
    await expect(t.mutation(api.api.preferences.save, JAPANESE_WITH_ENGLISH)).rejects.toThrow(/unauthorized/);
  });

  test("a removed Viewer's languages go, and no one else's", async () => {
    await mara.as.mutation(api.api.preferences.save, JAPANESE_WITH_ENGLISH);
    await kim.as.mutation(api.api.preferences.save, JAPANESE_WITH_ENGLISH);
    const admin = await asAdmin(t);
    expect(await admin.mutation(api.api.viewers.remove, { id: mara.id })).toEqual({ ok: true });
    expect((await preferenceRows()).map((row) => row.viewerId)).toEqual([kim.id]);
  });
});
