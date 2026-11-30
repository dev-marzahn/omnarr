export type WebOriginSettings = { webUrl?: string; webPort?: string };

export function trustedWebOrigin(origin: string | null | undefined, { webUrl, webPort }: WebOriginSettings): string | undefined {
  if (webUrl) return webUrl;
  if (!origin) return undefined;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return undefined;
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.origin !== origin) return undefined;
  const port = url.port || (url.protocol === 'https:' ? '443' : '80');
  return port === (webPort || '3000') ? origin : undefined;
}
