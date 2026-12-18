export const SCENARIO_KINDS = ['e2e', 'ui', 'screenshot'] as const;
export type ScenarioKind = (typeof SCENARIO_KINDS)[number];

export function isScenarioKind(value: unknown): value is ScenarioKind {
  return typeof value === 'string' && (SCENARIO_KINDS as readonly string[]).includes(value);
}
