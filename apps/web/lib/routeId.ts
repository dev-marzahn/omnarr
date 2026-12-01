import type { Id, TableNames } from '@omnarr/backend/dataModel';

export type RouteParam = string | null | (string | null)[] | undefined;

export function routeId<Table extends TableNames>(param: RouteParam): Id<Table> | undefined {
  const value = Array.isArray(param) ? param[0] : param;
  return value ? (value as Id<Table>) : undefined;
}
