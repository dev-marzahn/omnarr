import { z } from 'zod';

const KEY = 'omnarr-last-viewer';

const LastViewer = z.discriminatedUnion('signedOut', [
  z.object({ signedOut: z.literal(true) }),
  z.object({ signedOut: z.literal(false), viewerId: z.string().min(1) }),
]);
export type LastViewer = z.infer<typeof LastViewer>;

const remember = (viewer: LastViewer) => localStorage.setItem(KEY, JSON.stringify(viewer));

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function readLastViewer(): LastViewer | undefined {
  const kept = localStorage.getItem(KEY);
  return kept === null ? undefined : LastViewer.safeParse(parseJson(kept)).data;
}

export const rememberViewer = (viewerId: string) => remember({ signedOut: false, viewerId });
export const rememberSignOut = () => remember({ signedOut: true });
export const forgetLastViewer = () => localStorage.removeItem(KEY);
