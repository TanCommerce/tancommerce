import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import {
  closeStore,
  commitDocument,
  getStorage,
  runEventDispatch,
} from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";
import { deliverOrderWebhook } from "../src/order-webhooks.ts";
import { orderDeliveryId } from "../src/order-webhook-delivery.ts";

it("dispatches configured order notifications after CMS commits", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "tancommerce-order-webhooks-"));
  try {
    const definition = createTancommerceDefinition({ cart: true });
    const send = vi.fn(async (_input: { body: string }) => ({ status: 204 }));
    const recordAttempt = vi.fn(async () => {});
    defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
      blockTypes: [],
      dataDir,
      storage: createPgliteStorage,
      events: { dispatch: "manual" },
      plugins: [
        tancommerce({
          definition,
          resolveCartOwner: () => null,
          orderWebhooks: {
            resolveSubscriptions: async ({ storeId, orderId }) =>
              storeId === "tancommerce" && orderId === "order-1"
                ? [
                    {
                      id: "sub-1",
                      url: "https://merchant.example.test/hooks",
                      secret: "a".repeat(32),
                    },
                  ]
                : [],
            send,
            recordAttempt,
          },
        }),
      ],
    });
    const order = {
      orderNumber: "order-1",
      checkoutAttemptId: "order-1",
      currency: "USD",
      published: false,
    };
    await commitDocument("order", "order-1", order);
    await runEventDispatch();
    await commitDocument("order", "order-1", { ...order, status: "processing" });
    await runEventDispatch();
    expect(
      send.mock.calls.map(
        ([input]) => z.object({ topic: z.string() }).parse(JSON.parse(input.body)).topic,
      ),
    ).toEqual(["order.created", "order.updated"]);
    expect(recordAttempt).toHaveBeenCalledTimes(2);
  } finally {
    await closeStore();
    await rm(dataDir, { recursive: true, force: true });
  }
}, 30_000);

it("retains a redacted delivery checkpoint across CMS restarts", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "tancommerce-webhook-restart-"));
  const send = vi.fn(async () => ({ status: 204 }));
  const options = {
    resolveSubscriptions: async () => [
      {
        id: "sub-1",
        url: "https://merchant.example.test/hooks",
        secret: "a".repeat(32),
      },
    ],
    send,
    recordAttempt: async () => {},
  };
  const configure = () => {
    const definition = createTancommerceDefinition({ cart: true });
    defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
      blockTypes: [],
      dataDir,
      storage: createPgliteStorage,
      events: { dispatch: "manual" },
      plugins: [tancommerce({ definition, resolveCartOwner: () => null, orderWebhooks: options })],
    });
  };
  const event = { id: "event-1", documentId: "order-1", occurredAt: "2026-12-26T12:00:00.000Z" };
  try {
    configure();
    await commitDocument("order", "order-1", {
      orderNumber: "order-1",
      checkoutAttemptId: "order-1",
      currency: "USD",
      published: false,
    });
    await deliverOrderWebhook("store-1", "order.created", event, options);
    await closeStore();
    configure();
    await deliverOrderWebhook("store-1", "order.created", event, options);
    expect(send).toHaveBeenCalledTimes(1);
    const row = await (
      await getStorage()
    ).getDocument("order_webhook_delivery", orderDeliveryId("store-1", "event-1", "sub-1"));
    expect(row?.doc.published).toBe(false);
    expect(row?.doc.checkpoint).toMatchObject({
      state: "delivered",
      attempt: 1,
      auditPending: false,
    });
    expect(JSON.stringify(row?.doc)).not.toContain("merchant.example.test");
    expect(JSON.stringify(row?.doc)).not.toContain("a".repeat(32));
  } finally {
    await closeStore();
    await rm(dataDir, { recursive: true, force: true });
  }
}, 30_000);
