import { DEVELOPMENT_VERSION } from './version';

type Build = { omnarrVersion: string; omnarrChannel: string };

const UNRELEASED_CHANNELS = ['canary', 'nightly'];

const isUnreleased = ({ omnarrVersion, omnarrChannel }: Build): boolean =>
  omnarrChannel ? UNRELEASED_CHANNELS.includes(omnarrChannel) : omnarrVersion === DEVELOPMENT_VERSION || omnarrVersion.includes('+');

export function featuresOf(build: Build) {
  const unreleased = isUnreleased(build);
  return {
    offlineDownloads: unreleased,
  };
}

export const useFeatures = () => featuresOf(useRuntimeConfig().public);
