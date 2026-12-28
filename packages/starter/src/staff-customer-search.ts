import { z } from "zod";

export const staffCustomerSearch = z.object({
  search: z.string().trim().max(100).optional(),
  from: z.union([z.iso.date(), z.literal("").transform(() => undefined)]).optional(),
  to: z.union([z.iso.date(), z.literal("").transform(() => undefined)]).optional(),
  cursor: z.uuid().optional(),
  customer: z.uuid().optional(),
});
