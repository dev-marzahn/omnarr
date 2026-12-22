export const progressName = (stage: string, line: string): string => [stage, line].filter(Boolean).join(' · ');
