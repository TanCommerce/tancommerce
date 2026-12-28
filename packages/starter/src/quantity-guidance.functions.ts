import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { loadOrderQuantityGuidance, loadQuantityGuidance } from "./quantity-guidance.server.ts";

/** Public guidance only. Cart and checkout always enforce current server rules. */
export const loadCartQuantityGuidance = createServerFn({ method: "POST" })
  .validator(z.strictObject({ variantIds: z.array(z.string().min(1).max(200)).max(100) }))
  .handler(({ data }) => loadQuantityGuidance(getRequest(), data.variantIds));

export const loadCartOrderQuantityGuidance = createServerFn({ method: "GET" }).handler(() =>
  loadOrderQuantityGuidance(getRequest()),
);
