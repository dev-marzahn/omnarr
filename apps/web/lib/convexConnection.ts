import type { AuthTokenFetcher, ConvexClient } from 'convex/browser';

export type ConvexConnection = Pick<ConvexClient, 'onUpdate' | 'query' | 'mutation' | 'action' | 'connectionState'> & {
  setAuth(fetchToken: AuthTokenFetcher): void;
  reconnect(): void;
};

export function isReachable(convex: Pick<ConvexConnection, 'connectionState'>): boolean {
  const { isWebSocketConnected, connectionRetries } = convex.connectionState();
  return isWebSocketConnected || connectionRetries === 0;
}

export function createConvexConnection(connect: () => ConvexClient): ConvexConnection {
  let client = connect();
  let tokenFetcher: AuthTokenFetcher | undefined;
  return {
    onUpdate: (query, args, callback, onError) => client.onUpdate(query, args, callback, onError),
    query: (query, args) => client.query(query, args),
    mutation: (mutation, args, options) => client.mutation(mutation, args, options),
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
