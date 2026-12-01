import { z } from 'zod';

import { CastMember, WorkDetails } from '../metadata.ts';

export const TitleCastMember = CastMember.omit({ profilePath: true }).extend({ photoUrl: z.string().optional() }).strict();
export type TitleCastMember = z.infer<typeof TitleCastMember>;

export const TitleDetails = WorkDetails.extend({ cast: z.array(TitleCastMember) }).strict();
export type TitleDetails = z.infer<typeof TitleDetails>;
