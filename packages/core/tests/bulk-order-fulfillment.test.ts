import { CmsError } from "@tanstack/cms-core";
import { expect, it } from "vite-plus/test";
import { runBulkOrderFulfillment } from "../src/bulk-order-fulfillment.ts";

it("reports independent failures without preventing later authorized orders", async () => {
  const result = await runBulkOrderFulfillment(
    { orderIds: ["denied", "ineligible", "unknown", "complete"] },
    async (id) => {
      if (id === "denied") {
        throw new CmsError("Order not found.", "NOT_FOUND");
      }
      if (id === "ineligible") {
        throw new CmsError("Not eligible.", "CONFLICT");
      }
      if (id === "unknown") {
        throw new Error("Storage unavailable");
      }
      return { status: "fulfilled" };
    },
  );
  expect(result.results).toEqual([
    { orderId: "denied", status: "not_found" },
    { orderId: "ineligible", status: "ineligible" },
    { orderId: "unknown", status: "unconfirmed" },
    { orderId: "complete", status: "fulfilled" },
  ]);
});
