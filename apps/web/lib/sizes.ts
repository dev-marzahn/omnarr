type Unit = { bytes: number; name: string; digits: number };

const GB: Unit = { bytes: 1e9, name: 'GB', digits: 1 };
const MB: Unit = { bytes: 1e6, name: 'MB', digits: 0 };
const KB: Unit = { bytes: 1e3, name: 'KB', digits: 0 };

const ROUNDS_TO_ONE_GB = 999.5e6;
const ROUNDS_TO_ONE_MB = 999.5e3;
const SMALLEST_IN_GB = 0.1e9;

function unitOf(bytes: number): Unit {
  if (bytes >= ROUNDS_TO_ONE_GB) return GB;
  return bytes >= ROUNDS_TO_ONE_MB ? MB : KB;
}

const inUnit = (bytes: number, unit: Unit): string => (bytes / unit.bytes).toFixed(unit.digits);

export function sizeOf(bytes: number): string {
  const unit = unitOf(bytes);
  return `${inUnit(bytes, unit)} ${unit.name}`;
}

export function doneOf(doneBytes: number, totalBytes: number): string {
  const unit = unitOf(totalBytes);
  const done = unit === GB && doneBytes < SMALLEST_IN_GB ? `${Math.floor(doneBytes / MB.bytes)} MB` : inUnit(doneBytes, unit);
  return `${done} of ${sizeOf(totalBytes)}`;
}
