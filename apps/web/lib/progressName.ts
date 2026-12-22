export function progressName(stage: string, line: string): string {
  const lineSaysStage = line.startsWith(stage);
  return lineSaysStage ? line : [stage, line].filter(Boolean).join(' · ');
}
