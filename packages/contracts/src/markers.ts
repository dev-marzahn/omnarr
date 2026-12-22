import { z } from 'zod';

export const MarkerSource = z.enum(['chapters', 'fingerprint']);
export type MarkerSource = z.infer<typeof MarkerSource>;

export const Marker = z
  .object({ startSeconds: z.number().nonnegative(), endSeconds: z.number().nonnegative(), source: MarkerSource })
  .strict()
  .refine(({ startSeconds, endSeconds }) => startSeconds < endSeconds, 'a marker starts before it ends');
export type Marker = z.infer<typeof Marker>;

export const Markers = z.object({ intro: Marker.optional(), credits: Marker.optional() }).strict();
export type Markers = z.infer<typeof Markers>;
