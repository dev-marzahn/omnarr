import { describe, expect, test } from 'vite-plus/test';

import { layoutForRoute, TV_LAYOUT } from '../lib/shells';
import { isTvDocumentActive, isTvMode, isTvUserAgent, TV_MENU_IDS, TV_UA_TOKEN, tvQueryOverride } from '../lib/tv';

const DESKTOP_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';
const PHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1';
const TV_UA = `Mozilla/5.0 (Linux; Android 11; AFTMM) AppleWebKit/537.36 Chrome/131.0.0.0 ${TV_UA_TOKEN}1.0.0`;

describe('TV detection', () => {
  test('matches the OmnarrTV/ user agent token', () => {
    expect(isTvUserAgent(TV_UA)).toBe(true);
    expect(isTvUserAgent(DESKTOP_UA)).toBe(false);
    expect(isTvUserAgent(PHONE_UA)).toBe(false);
  });

  test('parses ?tv=1 and ?tv=0 overrides from strings and query objects', () => {
    expect(tvQueryOverride('?tv=1')).toBe(true);
    expect(tvQueryOverride('?foo=bar&tv=1')).toBe(true);
    expect(tvQueryOverride('?tv=0')).toBe(false);
    expect(tvQueryOverride('?tv=yes')).toBeUndefined();
    expect(tvQueryOverride('')).toBeUndefined();
    expect(tvQueryOverride({ tv: '1' })).toBe(true);
    expect(tvQueryOverride({ tv: ['1'] })).toBe(true);
    expect(tvQueryOverride({ tv: '0' })).toBe(false);
    expect(tvQueryOverride({})).toBeUndefined();
  });

  test('enables TV mode for OmnarrTV/ UA or ?tv=1, and never for a normal browser without it', () => {
    expect(isTvMode(TV_UA, '')).toBe(true);
    expect(isTvMode(TV_UA, '?tv=0')).toBe(true);
    expect(isTvMode(DESKTOP_UA, '?tv=1')).toBe(true);
    expect(isTvMode(DESKTOP_UA, '', true)).toBe(true);
    expect(isTvMode(DESKTOP_UA, '?tv=0', true)).toBe(false);
    expect(isTvMode(DESKTOP_UA, '')).toBe(false);
    expect(isTvMode(PHONE_UA, '')).toBe(false);
  });

  test('chooses the TV layout only for player routes when TV mode is active', () => {
    expect(layoutForRoute('player', true)).toBe(TV_LAYOUT);
    expect(layoutForRoute('player', false)).toBe('player');
    expect(layoutForRoute(false, true)).toBe(false);
    expect(layoutForRoute('default', true)).toBe('default');
    expect(layoutForRoute('auth', true)).toBe('auth');
    expect(layoutForRoute(undefined, true)).toBeUndefined();
  });

  test('applies TV root document attributes on watch and /tv routes, never on admin routes', () => {
    expect(isTvDocumentActive(true, '/watch')).toBe(true);
    expect(isTvDocumentActive(true, '/watch/library')).toBe(true);
    expect(isTvDocumentActive(true, '/watch/play/u1')).toBe(true);
    expect(isTvDocumentActive(true, '/tv/code')).toBe(true);
    expect(isTvDocumentActive(true, '/tv/who')).toBe(true);
    expect(isTvDocumentActive(true, '/tv/pin')).toBe(true);
    expect(isTvDocumentActive(true, '/library')).toBe(false);
    expect(isTvDocumentActive(true, '/settings/viewers')).toBe(false);
    expect(isTvDocumentActive(false, '/watch')).toBe(false);
    expect(isTvDocumentActive(false, '/tv/code')).toBe(false);
  });

  test('exposes all six TV menu destinations', () => {
    expect(TV_MENU_IDS).toEqual(['home', 'library', 'languages', 'pin', 'switchViewer', 'signOut']);
  });
});
