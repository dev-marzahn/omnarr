import { type AuthTokenFetcher, type ConvexClient, ConvexHttpClient } from 'convex/browser';
import type { FunctionArgs, FunctionReference, FunctionReturnType } from 'convex/server';

type Mutate = <Mutation extends FunctionReference<'mutation'>>(mutation: Mutation, args: FunctionArgs<Mutation>) => Promise<FunctionReturnType<Mutation>>;

export type ConvexConnection = Pick<ConvexClient, 'onUpdate' | 'query' | 'mutation' | 'action' | 'connectionState'> & {
  mutationOutlivingPage: Mutate;
  setAuth(fetchToken: AuthTokenFetcher): void;
  reconnect(): void;
};

export function isReachable(convex: Pick<ConvexConnection, 'connectionState'>): boolean {
  const { isWebSocketConnected, connectionRetries } = convex.connectionState();
  return isWebSocketConnected || connectionRetries === 0;
}

const fetchOutlivingPage: typeof fetch = (input, init) => fetch(input, { ...init, keepalive: true });

export function createConvexConnection(connect: () => ConvexClient): ConvexConnection {
  let client = connect();
  let tokenFetcher: AuthTokenFetcher | undefined;
  return {
    onUpdate: (query, args, callback, onError) => client.onUpdate(query, args, callback, onError),
    query: (query, args) => client.query(query, args),
    mutation: (mutation, args, options) => client.mutation(mutation, args, options),
    mutationOutlivingPage(mutation, args) {
      const http = new ConvexHttpClient(client.client.url, { auth: client.getAuth()?.token, fetch: fetchOutlivingPage });
      return http.mutation(mutation, args, { skipQueue: true });
    },
    action: (action, args) => client.action(action, args),
    connectionState: () => client.connectionState(),
    setAuth(fetchToken) {
      tokenFetcher = fetchToken;
      client.setAuth(fetchToken);
    },
    reconnect() {
      void client.close();
      client = connect();
      if (tokenFetcher) client.setAuth(tokenFetcher);
    },
  };
}
