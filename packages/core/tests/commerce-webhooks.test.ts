import { mkdtemp, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import {
  closeStore,
  commitDocument,
  deleteDocument,
  runEventDispatch,
  verifyWebhookSignature,
} from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { createPostgresStorage } from "@tanstack/cms-store-postgres";
import { expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";
import { deliverCommerceWebhook } from "../src/commerce-webhooks.ts";
import type { CommerceWebhookOptions } from "../src/commerce-webhooks.ts";

function webhookTestStorage() {
  const connectionString = process.env.TANCOMMERCE_TEST_POSTGRES_URL;
  return connectionString
    ? createPostgresStorage({
        connectionString,
        prefix: `tc_${randomUUID().replaceAll("-", "").slice(0, 16)}_`,
      })
    : createPgliteStorage;
}

it("dispatches authorized product and coupon lifecycle events without document contents", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "tancommerce-commerce-webhooks-"));
  const secret = "s".repeat(32);
  const send = vi.fn(async (_input: Parameters<CommerceWebhookOptions["send"]>[0]) => ({
    status: 204,
  }));
  const resolveSubscriptions = vi.fn(
    async (input: Parameters<CommerceWebhookOptions["resolveSubscriptions"]>[0]) =>
      input.storeId === "tancommerce" && ["product-1", "coupon-1"].includes(input.resourceId)
        ? [{ id: "sub-1", url: "https://merchant.example.test/hooks", secret }]
        : [],
  );
  const recordAttempt = vi.fn(
    async (_input: Parameters<CommerceWebhookOptions["recordAttempt"]>[0]) => {},
  );
  const options = { send, resolveSubscriptions, recordAttempt } satisfies CommerceWebhookOptions;
  try {
    const definition = createTancommerceDefinition({ cart: true });
    defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
      blockTypes: [],
      dataDir,
      storage: webhookTestStorage(),
      events: { dispatch: "manual" },
      plugins: [
        tancommerce({ definition, resolveCartOwner: () => null, commerceWebhooks: options }),
      ],
    });
    await commitDocument("product", "product-1", { title: "Mug", published: true });
    await commitDocument("coupon", "coupon-1", {
      code: "PRIVATE-CODE",
      discountType: "percent",
      amount: 1000,
      allowedBillingEmails: [{ email: "private@example.test" }],
      published: false,
    });
    await runEventDispatch();
    await commitDocument("product", "product-1", { title: "Mug updated", published: true });
    await commitDocument("coupon", "coupon-1", {
      code: "PRIVATE-CODE",
      discountType: "percent",
      amount: 2000,
      published: false,
    });
    await runEventDispatch();
    await deleteDocument("product", "product-1");
    await deleteDocument("coupon", "coupon-1");
    await runEventDispatch();
    const bodies = send.mock.calls.map(([input]) =>
      z.object({ topic: z.string(), resourceId: z.string() }).parse(JSON.parse(input.body)),
    );
    expect(bodies.map(({ topic }) => topic).sort()).toEqual([
      "coupon.created",
      "coupon.deleted",
      "coupon.updated",
      "product.created",
      "product.deleted",
      "product.updated",
    ]);
    for (const [input] of send.mock.calls) {
      expect(input.body).not.toMatch(/PRIVATE-CODE|private@example|Mug/);
      expect(
        await verifyWebhookSignature({
          secret,
          body: input.body,
          timestamp: input.headers["x-tancommerce-webhook-timestamp"] ?? null,
          signature: input.headers["x-tancommerce-webhook-signature"] ?? null,
        }),
      ).toBe(true);
    }
    expect(recordAttempt).toHaveBeenCalledTimes(6);
    expect(resolveSubscriptions).toHaveBeenCalledWith(
      expect.objectContaining({
        storeId: "tancommerce",
        resourceId: "coupon-1",
        topic: "coupon.deleted",
      }),
    );
    const retryEvent = {
      id: "retry-event",
      documentId: "product-1",
      occurredAt: "2026-12-29T00:00:00.000Z",
      collection: "product",
      type: "document.updated" as const,
    };
    send.mockResolvedValueOnce({ status: 503 });
    await expect(
      deliverCommerceWebhook("tancommerce", "product.updated", retryEvent, options),
    ).rejects.toThrow();
    await deliverCommerceWebhook("tancommerce", "product.updated", retryEvent, options);
    const attempts = recordAttempt.mock.calls
      .slice(-2)
      .map(([input]) => [input.attempt, input.outcome]);
    expect(attempts).toEqual([
      [1, "failed"],
      [2, "delivered"],
    ]);
    await deliverCommerceWebhook("tancommerce", "product.updated", retryEvent, options);
    expect(send).toHaveBeenCalledTimes(8);
    await deliverCommerceWebhook("another-store", "product.updated", retryEvent, options);
    expect(send).toHaveBeenCalledTimes(8);
  } finally {
    await closeStore();
    await rm(dataDir, { recursive: true, force: true });
  }
}, 30_000);

it("rejects mismatched event types and collections before resolving subscriptions", async () => {
  const resolveSubscriptions = vi.fn(async () => []);
  const send = vi.fn(async () => ({ status: 204 }));
  const options = { resolveSubscriptions, send, recordAttempt: async () => {} };
  const event = {
    id: "event-1",
    documentId: "product-1",
    occurredAt: "2026-12-29T00:00:00.000Z",
    collection: "coupon",
    type: "document.created" as const,
  };
  await deliverCommerceWebhook("store", "product.created", event, options);
  await deliverCommerceWebhook("store", "coupon.deleted", event, options);
  expect(resolveSubscriptions).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it("requires explicit private customer configuration and delivers only customer IDs", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "tancommerce-customer-webhooks-"));
  const send = vi.fn(async (_input: Parameters<CommerceWebhookOptions["send"]>[0]) => ({
    status: 204,
  }));
  const options = {
    customerEvents: true,
    resolveSubscriptions: async ({ storeId, resourceId }) =>
      storeId === "tancommerce" && resourceId === "customer-1"
        ? [{ id: "sub-1", url: "https://merchant.example.test/hooks", secret: "s".repeat(32) }]
        : [],
    send,
    recordAttempt: async () => {},
  } satisfies CommerceWebhookOptions;
  try {
    const noCustomers = createTancommerceDefinition({ cart: true });
    expect(() =>
      tancommerce({
        definition: noCustomers,
        resolveCartOwner: () => null,
        commerceWebhooks: options,
      }),
    ).toThrow("private customer collection");
    expect(() => createTancommerceDefinition({ customers: true })).toThrow();
    const definition = createTancommerceDefinition({ cart: true, customers: true });
    defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
      blockTypes: [],
      dataDir,
      storage: webhookTestStorage(),
      events: { dispatch: "manual" },
      plugins: [
        tancommerce({ definition, resolveCartOwner: () => null, commerceWebhooks: options }),
      ],
    });
    await expect(
      commitDocument("customer", "customer-1", {
        email: "private@example.test",
        published: true,
      }),
    ).rejects.toThrow("Customer records must remain unpublished.");
    await commitDocument("customer", "customer-1", {
      email: "private@example.test",
      name: "Private Name",
      published: false,
    });
    await runEventDispatch();
    const { getAs, listAs, publicContext } = await import("@tanstack/cms-core/server");
    expect(
      await getAs(publicContext(), { collection: "customer", id: "customer-1", populate: false }),
    ).toBeNull();
    expect(
      (await listAs(publicContext(), { collection: "customer", populate: false })).items,
    ).toHaveLength(0);
    await commitDocument("customer", "customer-1", {
      email: "private@example.test",
      name: "Changed Name",
      published: false,
    });
    await runEventDispatch();
    await deleteDocument("customer", "customer-1");
    await runEventDispatch();
    expect(
      send.mock.calls.map(([input]) =>
        z.object({ topic: z.string(), resourceId: z.string() }).parse(JSON.parse(input.body)),
      ),
    ).toEqual([
      { topic: "customer.created", resourceId: "customer-1" },
      { topic: "customer.updated", resourceId: "customer-1" },
      { topic: "customer.deleted", resourceId: "customer-1" },
    ]);
    for (const [input] of send.mock.calls) {
      expect(input.body).not.toMatch(/private@example|Private Name|Changed Name/);
    }
  } finally {
    await closeStore();
    await rm(dataDir, { recursive: true, force: true });
  }
}, 30_000);

it("does not deliver customer events without explicit opt-in", async () => {
  const send = vi.fn(async () => ({ status: 204 }));
  const resolveSubscriptions = vi.fn(async () => []);
  await deliverCommerceWebhook(
    "store",
    "customer.created",
    {
      id: "event-1",
      documentId: "customer-1",
      occurredAt: "2026-12-29T00:00:00.000Z",
      collection: "customer",
      type: "document.created",
    },
    { send, resolveSubscriptions, recordAttempt: async () => {} },
  );
  expect(resolveSubscriptions).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});
