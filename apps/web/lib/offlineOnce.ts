export type OncePerViewer = { isDone: (viewerId: string) => boolean; markDone: (viewerId: string) => void };

export function oncePerViewer(name: string): OncePerViewer {
  const doneHere = new Set<string>();
  const keyOf = (viewerId: string) => `omnarr.offline.${name}.${viewerId}`;
  return {
    isDone(viewerId) {
      if (doneHere.has(viewerId)) return true;
      try {
        return localStorage.getItem(keyOf(viewerId)) !== null;
      } catch {
        return false;
      }
    },
    markDone(viewerId) {
      doneHere.add(viewerId);
      try {
        localStorage.setItem(keyOf(viewerId), 'done');
      } catch {
        return;
      }
    },
  };
}
