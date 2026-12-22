import type { PlayerUnitRow, PlayerWork } from '@omnarr/contracts';

import type { OfflineTitle } from './offline/record';

export const offlineTitleOf = (unit: PlayerUnitRow, { workId, kind, title, year, posterUrl, backdropUrl }: PlayerWork): OfflineTitle => ({
  ...unit,
  work: { workId, kind, title, year, posterUrl, backdropUrl },
});
