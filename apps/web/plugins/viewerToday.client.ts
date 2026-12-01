import { localDate, msToNextLocalDay } from '~/lib/viewerDates';

export default defineNuxtPlugin((nuxtApp) => {
  const today = useTodayState();
  let timer: ReturnType<typeof setTimeout>;
  const turnOverAtMidnight = () => {
    timer = setTimeout(() => {
      today.value = localDate(new Date());
      turnOverAtMidnight();
    }, msToNextLocalDay(new Date()));
  };
  turnOverAtMidnight();
  const stop = () => clearTimeout(timer);
  nuxtApp.vueApp.onUnmount(stop);
  import.meta.hot?.dispose(stop);
});
