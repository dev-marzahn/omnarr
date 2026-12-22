import type { OfflineLinks } from '@omnarr/contracts';

import type { OfflineExtras, StoredSubtitle } from './record';
import { pause, STALLED_AFTER_MS, stallGuard } from './timing';
import { type CutShort, refusedBy } from './transfer';

export type TitleUrls = {
  video: string;
  subtitles: OfflineLinks['subtitles'];
  picture: string | undefined;
};

const ASK_AGAIN_MS = 5_000;
const LEAVE_OUT_AFTER_MS = 60 * 60_000;
const GATEWAY_TIMEOUTS = [504, 524];

type Answer<T> = { body: T } | { status: number };
type Read<T> = (response: Response) => Promise<T>;

function readingWith(moved: () => void, { body, headers }: Response): Response {
  const watched = new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
    transform(piece, controller) {
      moved();
      controller.enqueue(piece);
    },
  });
  return new Response(body?.pipeThrough(watched), { headers });
}

async function ask<T>(url: string, method: 'GET' | 'HEAD', read: Read<T>, signal: AbortSignal): Promise<Answer<T> | undefined> {
  const guard = stallGuard(STALLED_AFTER_MS, signal);
  try {
    const response = await fetch(url, { method, signal: guard.signal });
    return response.ok ? { body: await read(readingWith(guard.moved, response)) } : { status: response.status };
  } catch {
    return undefined;
  } finally {
    guard.end();
  }
}

export async function fetchExtras(urls: TitleUrls, onStreamAnswer: () => void, signal: AbortSignal): Promise<{ extras: OfflineExtras } | CutShort> {
  async function askStream<T>(url: string, method: 'GET' | 'HEAD', read: Read<T>): Promise<Answer<T> | undefined> {
    const answer = await ask(url, method, read, signal);
    if (answer) onStreamAnswer();
    return answer;
  }

  async function videoOutOfReach(): Promise<CutShort | undefined> {
    const head = await askStream(urls.video, 'HEAD', () => Promise.resolve(true));
    if (!head) return { name: 'noConnection' };
    return 'status' in head ? refusedBy(head.status) : undefined;
  }

  async function fetchSubtitle(url: string): Promise<{ webVtt: string } | { name: 'leftOut' } | CutShort> {
    const leaveOutAt = Date.now() + LEAVE_OUT_AFTER_MS;
    while (true) {
      const answer = await askStream(url, 'GET', (response) => response.text());
      if (answer && 'body' in answer) return { webVtt: answer.body };
      const outOfReach = await videoOutOfReach();
      if (outOfReach) return outOfReach;
      if (answer && !GATEWAY_TIMEOUTS.includes(answer.status)) return answer.status === 404 ? { name: 'leftOut' } : refusedBy(answer.status);
      if (Date.now() >= leaveOutAt) return { name: 'leftOut' };
      await pause(ASK_AGAIN_MS, signal);
    }
  }

  const subtitles: StoredSubtitle[] = [];
  for (const { url, ...track } of urls.subtitles) {
    const subtitle = await fetchSubtitle(url);
    if ('webVtt' in subtitle) subtitles.push({ ...track, ...subtitle });
    else if (subtitle.name !== 'leftOut') return subtitle;
  }
  if (urls.picture === undefined) return { extras: { subtitles } };
  const image = await ask(urls.picture, 'GET', (response) => response.blob(), signal);
  if (image && 'body' in image) return { extras: { subtitles, image: image.body } };
  return (await videoOutOfReach()) ?? { extras: { subtitles } };
}
