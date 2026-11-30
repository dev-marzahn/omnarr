import { trustedWebOrigin } from '@omnarr/contracts/webOrigin';

export function originsFor(request: Request | undefined, { siteUrl, webPort }: { siteUrl?: string; webPort?: string }): string[] {
  const origin = trustedWebOrigin(request?.headers.get('origin'), { webUrl: siteUrl, webPort });
  return origin ? [origin] : [];
}
