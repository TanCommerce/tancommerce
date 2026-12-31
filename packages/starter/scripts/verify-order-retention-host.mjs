import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import {
  closeStore,
  commitDocument,
  getStorage,
  restoreDocument,
  systemContext,
} from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import {
  createTancommerceDefinition,
  tancommerce,
  loadOrderRetentionPolicy,
  planOrderRetention,
  orderRetentionPolicySchema,
  previewOrderTrashRetention,
  trashOrderForRetention,
} from "tancommerce";

const origin = "https://retention-host.example.test";
const directory = await mkdtemp(join(tmpdir(), "tancommerce-retention-host-"));
function operation(name, input = {}, staff = false, method = "GET") {
  const url = new URL(`/api/cms/v1/ops/${name}`, origin);
  if (method === "GET") {
    url.searchParams.set("input", JSON.stringify(input));
  }
  return createCmsApiHandler()(
    new Request(url, {
      method,
      headers: {
        origin,
        "content-type": "application/json",
        ...(staff ? { cookie: "staff=admin" } : null),
      },
      ...(method === "POST" ? { body: JSON.stringify(input) } : null),
    }),
  );
}
try {
  const definition = createTancommerceDefinition({ cart: true });
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    dataDir: directory,
    storage: createPgliteStorage,
    auth: {
      getUser: ({ request }) =>
        request.headers.get("cookie") === "staff=admin"
          ? { id: "staff-admin", name: "Test staff", email: "staff@example.test", role: "admin" }
          : null,
    },
    plugins: [tancommerce({ definition, resolveCartOwner: () => null })],
  });
  const read = "tancommerceGetOrderRetentionSettings";
  const save = "tancommerceSaveOrderRetentionSettings";
  const initial = (await (await operation(read, {}, true)).json()).result;
  const policy = orderRetentionPolicySchema.parse({
    ...initial.policy,
    fulfilled: { amount: 1, unit: "months" },
    pending: { amount: 1, unit: "days" },
  });
  const input = { policy, expectedVersion: initial.version };
  assert.equal((await operation(read)).status, 403);
  assert.equal((await operation(save, input, false, "POST")).status, 403);
  assert.equal((await operation(save, input, true, "POST")).status, 200);
  assert.equal((await operation(save, input, true, "POST")).status, 409);
  assert.deepEqual(await loadOrderRetentionPolicy(), policy);
  const at = Date.parse("2026-01-31T12:00:00Z");
  const now = Date.parse("2026-02-28T12:00:00Z");
  assert.equal(
    planOrderRetention({
      policy,
      status: "fulfilled",
      paymentStatus: "paid",
      statusChangedAt: at,
      now,
      onHold: false,
    }).action,
    "anonymize",
  );
  assert.equal(
    planOrderRetention({
      policy,
      status: "processing",
      paymentStatus: "paid",
      statusChangedAt: at,
      now,
      onHold: false,
    }).action,
    "retain",
  );
  const orderId = randomUUID();
  const ctx = systemContext("seed an unpaid order for host retention verification");
  await commitDocument(
    "order",
    orderId,
    {
      checkoutAttemptId: orderId,
      orderNumber: orderId,
      amount: 2300,
      currency: "USD",
      items: [],
      status: "pending",
      paymentStatus: "unpaid",
      fulfillmentStatus: "ready",
      published: false,
    },
    { ctx, expectedRevision: 0, expectedPendingVersion: 0 },
  );
  await commitDocument(
    "checkout_attempt",
    orderId,
    {
      storeId: "host-test",
      cartKey: orderId,
      expiresAt: Date.now() - 1000,
      variantIds: [],
      quote: {},
      paymentStatus: "expired",
      reservationState: "released",
      published: false,
    },
    { ctx, expectedRevision: 0, expectedPendingVersion: 0 },
  );
  const subject = { store: "host-test", orderId, requestId: randomUUID() };
  const statusChangedAt = Date.now() - 3 * 86_400_000;
  const authorize = async ({ store }) => ({
    authorized: store === "host-test",
    onHold: false,
    statusChangedAt,
  });
  await assert.rejects(previewOrderTrashRetention({ ...subject, store: "other" }, authorize));
  const preview = await previewOrderTrashRetention(subject, authorize);
  await trashOrderForRetention({ ...subject, previewToken: preview.previewToken }, authorize);
  assert.ok((await (await getStorage()).getDocument("order", orderId)).deletedAt);
  await restoreDocument("order", orderId, { ctx });
  assert.ok(!(await (await getStorage()).getDocument("order", orderId)).deletedAt);
  process.stdout.write("Order retention policy host verification passed.\n");
} finally {
  await closeStore();
  await rm(directory, { recursive: true, force: true });
}
