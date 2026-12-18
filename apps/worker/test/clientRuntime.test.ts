// The client runtime store: what the reconciler learnt this
// session, read by `download.submit`, and the per-client lock that keeps an
// apply apart from a submit or a remove.
import { expect, test } from 'vite-plus/test';

import { ClientRuntimeStore } from '../src/runtime/clientRuntime.ts';

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
};

test('the lock runs one call per client at a time, in order', async () => {
  const store = new ClientRuntimeStore();
  const events: string[] = [];
  const first = deferred();
  const call = (name: string, gate?: Promise<void>) =>
    store.withClientLock('nzbget', async () => {
      events.push(`${name} start`);
      if (gate) await gate;
      events.push(`${name} end`);
      return name;
    });
  const pending = Promise.all([call('apply', first.promise), call('submit'), call('remove')]);
  await Promise.resolve();
  expect(events).toEqual(['apply start']);
  first.resolve();
  expect(await pending).toEqual(['apply', 'submit', 'remove']);
  expect(events).toEqual(['apply start', 'apply end', 'submit start', 'submit end', 'remove start', 'remove end']);
});

test('a failed call releases the lock', async () => {
  const store = new ClientRuntimeStore();
  await expect(store.withClientLock('nzbget', async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
  await expect(store.withClientLock('nzbget', async () => 'next')).resolves.toBe('next');
});

test("one client's lock doesn't hold another's calls", async () => {
  const store = new ClientRuntimeStore();
  const events: string[] = [];
  const gate = deferred();
  const slow = store.withClientLock('nzbget', async () => {
    await gate.promise;
    events.push('nzbget');
  });
  await store.withClientLock('qbittorrent', async () => events.push('qbittorrent'));
  gate.resolve();
  await slow;
  expect(events).toEqual(['qbittorrent', 'nzbget']);
});
