import { useFeatures } from '../features';
import { isTvUserAgent } from '../tv';

const isAndroidPhone = ({ userAgent, maxTouchPoints }: Navigator): boolean =>
  /\bAndroid\b/.test(userAgent) && /\bMobile\b/.test(userAgent) && maxTouchPoints > 0 && !isTvUserAgent(userAgent);

const isIPhone = ({ userAgent }: Navigator): boolean => /\biPhone\b/.test(userAgent);

export const downloadsHere = (): boolean => useFeatures().offlineDownloads && (isAndroidPhone(navigator) || isIPhone(navigator));
