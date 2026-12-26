import { z } from "zod";

const catalogDateSchema = z.iso.datetime({ offset: true });

export function catalogDateTimestamp(value: unknown): number | undefined {
  const parsed = catalogDateSchema.safeParse(value);
  if (!parsed.success) {
    return undefined;
  }
  const timestamp = Date.parse(parsed.data);
  return Number.isFinite(timestamp) ? timestamp : undefined;
}
