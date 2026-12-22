import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';
const ANDROID_PHONE = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36';
const FIREFOX_PHONE = 'Mozilla/5.0 (Android 16; Mobile; rv:145.0) Gecko/145.0 Firefox/145.0';
const ANDROID_TABLET = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';
const IPAD = 'Mozilla/5.0 (iPad; CPU OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';
const MAC_OR_IPAD = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15';
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';
const FIRE_TV = 'Mozilla/5.0 (Linux; Android 9; AFTKA; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/143.0.0.0 Mobile Safari/537.36';

async function downloadsHereOn(userAgent: string, maxTouchPoints: number): Promise<boolean> {
  vi.stubGlobal('navigator', { userAgent, maxTouchPoints });
  const { downloadsHere } = await import('../lib/offline/here');
  return downloadsHere();
}

beforeEach(() => vi.resetModules());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('whether downloads are offered', () => {
  test.each([
    ['an iPhone', IPHONE, 5, true],
    ['an Android phone', ANDROID_PHONE, 5, true],
    ['an Android phone in Firefox', FIREFOX_PHONE, 5, true],
    ['an Android tablet', ANDROID_TABLET, 5, false],
    ['an iPad asking for mobile pages', IPAD, 5, false],
    ['an iPad, which says it is a Mac', MAC_OR_IPAD, 5, false],
    ['a desktop', WINDOWS, 0, false],
    ['a desktop with a touch screen', WINDOWS, 10, false],
    ["a TV's own browser, which says it is mobile", FIRE_TV, 0, false],
    ['the TV app on a TV that reports touch', `${FIRE_TV} OmnarrTV/101.0.0`, 1, false],
  ])('on %s', async (_device, userAgent, maxTouchPoints, offered) => {
    expect(await downloadsHereOn(userAgent, maxTouchPoints)).toBe(offered);
  });

  test('not in a release, on any phone', async () => {
    vi.stubEnv('DEV', false);
    vi.stubEnv('VITE_OMNARR_VERSION', '100.0.2');
    expect(await downloadsHereOn(IPHONE, 5)).toBe(false);
    expect(await downloadsHereOn(ANDROID_PHONE, 5)).toBe(false);
  });
});
