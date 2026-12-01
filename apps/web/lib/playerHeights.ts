import { heightLabel, type PlaySource, type PlaySourceFormat } from '@omnarr/contracts';

export type Height = { height: number; label: string; source: PlaySource; bitRateKbps?: number };

const heightOf = (source: PlaySource, format: PlaySourceFormat): Height => ({
  height: format.heightClass,
  label: heightLabel(format.heightClass),
  source,
  ...(format.bitRateKbps === undefined ? {} : { bitRateKbps: format.bitRateKbps }),
});

export function playableHeights(sources: readonly PlaySource[], decodable: (format: PlaySourceFormat | null) => boolean): Height[] {
  const byHeight = new Map<number, Height>();
  for (const source of sources) {
    if (!source.format || !decodable(source.format) || byHeight.has(source.format.heightClass)) continue;
    byHeight.set(source.format.heightClass, heightOf(source, source.format));
  }
  return [...byHeight.values()].sort((a, b) => b.height - a.height);
}

export type QualityChoice = 'auto' | number;

export const qualityLabel = (choice: QualityChoice, playing: Height | undefined): string =>
  choice === 'auto' ? (playing ? `Auto (${playing.label})` : 'Auto') : (playing?.label ?? '');

export type HeightMenuItem = { label: string; type: 'checkbox'; checked: boolean; onSelect: () => void };

export function heightMenu(heights: readonly Height[], choice: QualityChoice, choose: (next: QualityChoice) => void): HeightMenuItem[] {
  const entries: { label: string; value: QualityChoice }[] = [
    { label: 'Auto', value: 'auto' },
    ...heights.map(({ label, height }) => ({ label, value: height })),
  ];
  return entries.map(({ label, value }) => ({ label, type: 'checkbox', checked: choice === value, onSelect: () => choose(value) }));
}
