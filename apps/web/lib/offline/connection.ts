import type { OfflineRecord, UnitId } from './record';

export type Running = { unitId: UnitId; connected: boolean };

export type Connection = {
  lostAt: (committedBytes: number) => void;
  reached: (committedBytes: number) => void;
  answered: () => void;
  end: () => void;
};

export function connectionFor(
  { unitId }: OfflineRecord,
  keepScreenOn: () => Promise<() => void>,
  onRunning: (running: Running | undefined) => void,
): Connection {
  let cutOffAt: number | undefined;
  let screen: Promise<() => void> | undefined;

  function letScreenSleep(): void {
    void screen?.then((release) => release());
    screen = undefined;
  }

  function connect(): void {
    cutOffAt = undefined;
    screen = keepScreenOn();
    onRunning({ unitId, connected: true });
  }

  function answered(): void {
    if (cutOffAt !== undefined) connect();
  }

  connect();
  return {
    lostAt(committedBytes) {
      cutOffAt = committedBytes;
      letScreenSleep();
      onRunning({ unitId, connected: false });
    },
    reached(committedBytes) {
      if (committedBytes !== cutOffAt) answered();
    },
    answered,
    end() {
      letScreenSleep();
      onRunning(undefined);
    },
  };
}
