import type { OfflineLinks, OfflineLinksResult, PlayRefusal } from '@omnarr/contracts';

import type { StopReason, UnitId } from './record';
import { pause } from './timing';

export type LinksRefusal = Extract<StopReason, 'gone' | 'notSetUp' | 'cantPlay'>;
export type LinksAnswer = { links: OfflineLinks } | { name: 'noConnection' } | { name: 'refused'; reason: LinksRefusal };

type RequestLinks = (unitId: UnitId) => Promise<OfflineLinksResult | undefined>;
export type AskLinks = (unitId: UnitId, signal: AbortSignal) => Promise<LinksAnswer>;

const LINKS_WITHIN_MS = 20_000;

const REFUSALS: Record<PlayRefusal, LinksRefusal> = { notPlayable: 'gone', streamNotSetUp: 'notSetUp' };

export function linksAsker(request: RequestLinks): AskLinks {
  const unanswered = new Map<UnitId, ReturnType<RequestLinks>>();

  function requestOnce(unitId: UnitId): ReturnType<RequestLinks> {
    const earlier = unanswered.get(unitId);
    if (earlier) return earlier;
    const requested = request(unitId).finally(() => unanswered.delete(unitId));
    unanswered.set(unitId, requested);
    return requested;
  }

  return async (unitId, signal) => {
    const result = await Promise.race([requestOnce(unitId), pause(LINKS_WITHIN_MS, signal)]);
    if (!result) return { name: 'noConnection' };
    return 'error' in result ? { name: 'refused', reason: REFUSALS[result.error] } : result;
  };
}
