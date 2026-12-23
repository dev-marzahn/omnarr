import { type AuthTokenFetcher, type ConnectionState, type ConvexClient, ConvexHttpClient } from 'convex/browser';
import type { FunctionArgs, FunctionReference, FunctionReturnType } from 'convex/server';
import { computed, type Ref, shallowRef } from 'vue';

import { reached } from './reached';

type Mutate = <Mutation extends FunctionReference<'mutation'>>(mutation: Mutation, args: FunctionArgs<Mutation>) => Promise<FunctionReturnType<Mutation>>;

type Subscribe = <Query extends FunctionReference<'query'>>(
  query: Query,
  args: FunctionArgs<Query>,
  onValue: (value: FunctionReturnType<Query>) => void,
  onError: (error: Error) => void,
) => () => void;

export type ConvexConnection = Pick<ConvexClient, 'query' | 'mutation' | 'action' | 'connectionState'> & {
  isAnswering: Readonly<Ref<boolean>>;
  onUpdate: Subscribe;
  mutationOutlivingPage: Mutate;
  setAuth(fetchToken: AuthTokenFetcher): void;
  untilConnected(signal?: AbortSignal): Promise<unknown>;
  reconnect(): void;
};

export function isReachable(convex: Pick<ConvexConnection, 'connectionState'>): boolean {
  const { isWebSocketConnected, connectionRetries } = convex.connectionState();
  return isWebSocketConnected || connectionRetries === 0;
}

const fetchOutlivingPage: typeof fetch = (input, init) => fetch(input, { ...init, keepalive: true });

type Socket = Pick<ConnectionState, 'isWebSocketConnected' | 'inflightMutations'>;
const NOT_CONNECTED: Socket = { isWebSocketConnected: false, inflightMutations: 0 };
const NO_CACHED_TOKEN = null;

export function createConvexConnection(connect: () => ConvexClient): ConvexConnection {
  const socket = shallowRef(NOT_CONNECTED);
  const isConnected = computed(() => socket.value.isWebSocketConnected);
  let client = open();
  let tokenFetcher: AuthTokenFetcher | undefined;
  let tokenKnown = Promise.resolve();
  let changesHeldBack = 0;

  function open(): ConvexClient {
    const opened = connect();
    socket.value = NOT_CONNECTED;
    opened.subscribeToConnectionState((state) => {
      if (opened === client) socket.value = state;
    });
    return opened;
  }

  function signIn(fetchToken: AuthTokenFetcher): void {
    tokenKnown = new Promise((resolve) => {
      client.setAuth(async (options) => {
        if (!options.forceRefreshToken) return NO_CACHED_TOKEN;
        const token = await fetchToken(options);
        setTimeout(resolve);
        return token;
      });
    });
  }

  async function changeOnceTokenKnown<Answer>(change: () => Promise<Answer>): Promise<Answer> {
    changesHeldBack++;
    await tokenKnown;
    changesHeldBack--;
    return change();
  }

  function connectionState(): ConnectionState {
    const state = client.connectionState();
    return { ...state, hasInflightRequests: state.hasInflightRequests || changesHeldBack > 0 };
  }

  return {
    isAnswering: computed(() => isConnected.value && socket.value.inflightMutations === 0),
    onUpdate(query, args, onValue, onError) {
      let isWanted = true;
      let unsubscribe = () => {};
      void tokenKnown.then(() => {
        if (isWanted) unsubscribe = client.onUpdate(query, args, onValue, onError);
      });
      return () => {
        isWanted = false;
        unsubscribe();
      };
    },
    query: (query, args) => tokenKnown.then(() => client.query(query, args)),
    mutation: (mutation, args, options) => changeOnceTokenKnown(() => client.mutation(mutation, args, options)),
    mutationOutlivingPage(mutation, args) {
      const http = new ConvexHttpClient(client.client.url, { auth: client.getAuth()?.token, fetch: fetchOutlivingPage });
      return http.mutation(mutation, args, { skipQueue: true });
    },
    action: (action, args) => changeOnceTokenKnown(() => client.action(action, args)),
    connectionState,
    setAuth(fetchToken) {
      tokenFetcher = fetchToken;
      signIn(fetchToken);
    },
    untilConnected: (signal) => reached(isConnected, (connected): connected is true => connected, signal),
    reconnect() {
      void client.close();
      client = open();
      if (tokenFetcher) signIn(tokenFetcher);
    },
  };
}
