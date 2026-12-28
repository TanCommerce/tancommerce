export function reconcileOrderFinancials(input: unknown): {
  referenceVersion: string;
  scope: string;
  canCutOver: false;
  matches: boolean;
  rows: Array<{ sourceOrderId: number; targetOrderId: string | null; differences: Array<string> }>;
  extraTargetIds: Array<string>;
  extraMappings: Array<number>;
};
