import { z } from 'zod';

export const Role = z.enum(['admin', 'viewer']);
export type Role = z.infer<typeof Role>;

export const ViewerDto = z.object({ id: z.string(), username: z.string(), role: Role, createdAt: z.number() }).strict();
export type ViewerDto = z.infer<typeof ViewerDto>;

export const ViewerList = z.array(ViewerDto);
export type ViewerList = z.infer<typeof ViewerList>;

export const CreateViewerRequest = z.object({ username: z.string(), password: z.string() });
export type CreateViewerRequest = z.infer<typeof CreateViewerRequest>;

export const RenameViewerRequest = z.object({ id: z.string(), username: z.string() });
export type RenameViewerRequest = z.infer<typeof RenameViewerRequest>;

export const ResetViewerPasswordRequest = z.object({ id: z.string(), password: z.string() });
export type ResetViewerPasswordRequest = z.infer<typeof ResetViewerPasswordRequest>;

export const RemoveViewerRequest = z.object({ id: z.string() });
export type RemoveViewerRequest = z.infer<typeof RemoveViewerRequest>;

export const ViewerAccountError = z.enum(['invalidUsername', 'weakPassword', 'usernameTaken', 'notFound', 'notAViewer']);
export type ViewerAccountError = z.infer<typeof ViewerAccountError>;

const refused = <Errors extends ViewerAccountError>(errors: readonly [Errors, ...Errors[]]) => z.object({ error: z.enum(errors) }).strict();

export const CreateViewerResult = z.union([z.object({ viewer: ViewerDto }).strict(), refused(['invalidUsername', 'weakPassword', 'usernameTaken'])]);
export type CreateViewerResult = z.infer<typeof CreateViewerResult>;

export const RenameViewerResult = z.union([z.object({ viewer: ViewerDto }).strict(), refused(['invalidUsername', 'usernameTaken', 'notFound', 'notAViewer'])]);
export type RenameViewerResult = z.infer<typeof RenameViewerResult>;

export const ResetViewerPasswordResult = z.union([z.object({ ok: z.literal(true) }).strict(), refused(['weakPassword', 'notFound', 'notAViewer'])]);
export type ResetViewerPasswordResult = z.infer<typeof ResetViewerPasswordResult>;

export const RemoveViewerResult = z.union([z.object({ ok: z.literal(true) }).strict(), refused(['notFound', 'notAViewer'])]);
export type RemoveViewerResult = z.infer<typeof RemoveViewerResult>;
