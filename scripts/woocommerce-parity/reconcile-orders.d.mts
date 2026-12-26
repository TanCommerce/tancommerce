export function reconcileOrders(
  plan: unknown,
  mappings: unknown,
  targets: unknown,
): {
  referenceVersion: string;
  canCutOver: false;
  matched: number;
  rows: Array<{ sourceOrderId: number; targetOrderId: string | null; differences: Array<string> }>;
  extraTargetIds: Array<string>;
  totals: Record<string, { planned: string; matched: string }>;
  matches: boolean;
};
