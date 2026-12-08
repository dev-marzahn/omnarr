// The PlaybackTarget port: what the `publish` job, the
// deletion of library files and the play poller need from a player, in
// platform terms only.
// Jellyfin is v1's only adapter; the platform's own players are a v2 seam.
// Setup and accounts stay in the Jellyfin adapter.
import type { ActivePlay } from '@omnarr/contracts';

export type WatchStateEntry = {
  user: string;
  path: string;
  positionMs: number;
  playedAt?: number;
};

export interface PlaybackTarget {
  observe(signal: AbortSignal): Promise<ActivePlay[]>;
  readWatchState(signal: AbortSignal): Promise<WatchStateEntry[]>;
}
