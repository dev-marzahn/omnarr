type LifecycleEvent = Event & { waitUntil(work: Promise<unknown>): void };
type FetchEvent = LifecycleEvent & { request: Request; respondWith(answer: Promise<Response>): void };

type ServiceWorkerScope = {
  registration: ServiceWorkerRegistration;
  addEventListener(type: 'install' | 'activate', listener: (event: LifecycleEvent) => void): void;
  addEventListener(type: 'fetch', listener: (event: FetchEvent) => void): void;
};

export const scope = self as unknown as ServiceWorkerScope;
