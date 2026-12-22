import { DEVELOPMENT_VERSION } from './version';

const isUnreleased = (version: string | undefined) => version !== undefined && (version === DEVELOPMENT_VERSION || version.includes('+'));

export function featuresOf(version: string | undefined) {
  const unreleased = isUnreleased(version);
  return {
    offlineDownloads: unreleased,
  };
}

export const featuresOfBuild = (isDevelopment: boolean) => featuresOf(isDevelopment ? DEVELOPMENT_VERSION : import.meta.env.VITE_OMNARR_VERSION);

export const features = featuresOfBuild(import.meta.env.DEV);
