export const inIphoneTab = (): boolean => /\biPhone\b/.test(navigator.userAgent) && !('standalone' in navigator && navigator.standalone === true);
