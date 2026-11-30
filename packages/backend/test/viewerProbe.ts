import { Role } from '@omnarr/contracts';
import { makeFunctionReference } from 'convex/server';
import { z } from 'zod';

import { viewerMutation, viewerQuery } from '../convex/lib/functions';

const ViewerContext = z.object({ id: z.string(), role: Role }).strict();
type ViewerContext = z.infer<typeof ViewerContext>;

const probeModule = {
  probe: viewerQuery({ args: {}, returns: ViewerContext, handler: (ctx): ViewerContext => ctx.viewer }),
  touch: viewerMutation({ args: {}, returns: ViewerContext, handler: (ctx): ViewerContext => ctx.viewer }),
};

export const viewerProbe = { '../convex/viewerProbe.ts': async () => probeModule };

export const probeViewer = makeFunctionReference<'query', Record<string, never>, ViewerContext>('viewerProbe:probe');
export const touchViewer = makeFunctionReference<'mutation', Record<string, never>, ViewerContext>('viewerProbe:touch');
