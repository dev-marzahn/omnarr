import { afterEach, expect, test, vi } from 'vite-plus/test';
import { ref } from 'vue';

import { makeAuthClient } from '../lib/authClient';
import { askForSessionOnceReached } from '../lib/sessionOnceReached';

afterEach(() => vi.unstubAllGlobals());

test('a session nobody could be asked for at the start is there once omnarr is reached, also when the first answer is lost', async () => {
  const session = { user: { id: 'ana', role: 'admin' }, session: { id: 'kept' } };
  const fetchSession = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('Failed to fetch'));
  vi.stubGlobal('fetch', fetchSession);
  const auth = makeAuthClient('https://omnarr.invalid', () => {});
  const store = auth.$store.atoms.session!;
  await auth.useSession().value.refetch();
  expect(store.get()).toMatchObject({ data: null, error: expect.any(TypeError) });

  const isReached = ref(false);
  askForSessionOnceReached(auth.useSession(), isReached);
  isReached.value = true;
  await vi.waitFor(() => expect(fetchSession).toHaveBeenCalledTimes(2));

  fetchSession.mockImplementation(async () => Response.json(session));
  isReached.value = false;
  isReached.value = true;
  await vi.waitFor(() => expect(store.get()).toMatchObject({ data: session, error: null }));

  isReached.value = false;
  isReached.value = true;
  await Promise.resolve();
  expect(fetchSession).toHaveBeenCalledTimes(3);
});

test('a start with a connection asks for the session once', async () => {
  const answer = Promise.withResolvers<Response>();
  const fetchSession = vi.fn<typeof fetch>(() => answer.promise);
  vi.stubGlobal('fetch', fetchSession);
  const session = makeAuthClient('https://omnarr.invalid', () => {}).useSession();
  const asked = session.value.refetch();
  await vi.waitFor(() => expect(fetchSession).toHaveBeenCalledOnce());

  askForSessionOnceReached(session, ref(true));
  answer.resolve(Response.json(null));
  await asked;
  expect(fetchSession).toHaveBeenCalledOnce();
});

test('a sign-out counts on this phone even when the server never hears of it, and nothing else counts as one', async () => {
  vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')));
  const onSignOut = vi.fn();
  const auth = makeAuthClient('https://omnarr.invalid', onSignOut);

  await expect(auth.getSession()).rejects.toThrow('Failed to fetch');
  expect(onSignOut).not.toHaveBeenCalled();
  await expect(auth.signOut()).rejects.toThrow('Failed to fetch');
  expect(onSignOut).toHaveBeenCalledOnce();
});
