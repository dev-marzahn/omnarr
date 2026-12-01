import { ViewerPreferences } from '@omnarr/contracts';
import { z } from 'zod';

import { viewerMutation, viewerQuery } from '../lib/functions';
import { preferencesOf, savePreferences } from '../player/preferences';

export const get = viewerQuery({
  args: {},
  returns: ViewerPreferences,
  handler: (ctx) => preferencesOf(ctx, ctx.viewer.id),
});

export const save = viewerMutation({
  args: ViewerPreferences.shape,
  returns: z.null(),
  handler: async (ctx, preferences) => {
    await savePreferences(ctx, ctx.viewer.id, preferences);
    return null;
  },
});
