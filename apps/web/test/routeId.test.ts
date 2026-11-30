import { expect, test } from 'vite-plus/test';

import { routeId } from '../lib/routeId';

test('a route id is the one param or the first of a repeated one', () => {
  expect(routeId<'units'>('u1')).toBe('u1');
  expect(routeId<'units'>(['u1', 'u2'])).toBe('u1');
});

test('a missing or empty param is no id, so the page can skip its query', () => {
  expect(routeId<'units'>(undefined)).toBeUndefined();
  expect(routeId<'units'>('')).toBeUndefined();
  expect(routeId<'units'>([])).toBeUndefined();
});
