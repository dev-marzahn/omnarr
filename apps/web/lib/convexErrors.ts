export function errorCode(error: unknown): string | undefined {
  const data = (error as { data?: unknown } | null)?.data;
  return typeof data === 'object' && data !== null && 'code' in data && typeof data.code === 'string' ? data.code : undefined;
}

export const isUnauthorized = (error: unknown) => errorCode(error) === 'unauthorized';
