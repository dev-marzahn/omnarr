import { PlatformId } from '@omnarr/contracts';

import { defineMigration } from './_generated';

const PLATFORM_BY_ID = new Map<string, readonly PlatformId[]>([
  ...PlatformId.options.map((id) => [id, [id] as const] as const),
  ['chrome', ['desktopBrowser']],
  ['jellyfinAndroid', ['androidPhone']],
  ['jellyfinFireTv', ['androidTv', 'fireTv']],
]);

export default defineMigration({
  table: 'playbackProfiles',
  migrateOne: (_ctx, profile) => {
    const stored = profile.devices;
    if (!stored?.length) return undefined;
    const mapped = new Set(
      stored.flatMap((id) => {
        const next = PLATFORM_BY_ID.get(id);
        if (!next) throw new Error(`Unknown stored platform id: ${String(id)}`);
        return next;
      }),
    );
    const devices = PlatformId.options.filter((id) => mapped.has(id));
    const sameDevices = devices.length === stored.length && devices.every((id, i) => stored[i] === id);
    return sameDevices ? undefined : { devices };
  },
});
