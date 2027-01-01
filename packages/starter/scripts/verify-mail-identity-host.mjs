import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore } from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import {
  createTancommerceDefinition,
  tancommerce,
  setMailAdapter,
  getMailAdapter,
  withStoreMailIdentity,
} from "tancommerce";

const origin = "https://mail-host.example.test";
const directory = await mkdtemp(join(tmpdir(), "tancommerce-mail-host-"));
function operation(name, input = {}, method = "GET") {
  const url = new URL(`/api/cms/v1/ops/${name}`, origin);
  if (method === "GET") {
    url.searchParams.set("input", JSON.stringify(input));
  }
  return createCmsApiHandler()(
    new Request(url, {
      method,
      headers: { origin, "content-type": "application/json", cookie: "staff=admin" },
      ...(method === "POST" ? { body: JSON.stringify(input) } : null),
    }),
  );
}
try {
  const sent = [];
  setMailAdapter(
    withStoreMailIdentity({
      async send(message) {
        sent.push(message);
        return { id: "test" };
      },
    }),
  );
  const definition = createTancommerceDefinition();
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
    plugins: [tancommerce({ definition })],
  });
  const initial = await operation("tancommerceGetMailIdentitySettings");
  assert.equal(initial.status, 200);
  const initialSettings = (await initial.json()).result;
  assert.equal(initialSettings.identityEnabled, true);
  assert.deepEqual(initialSettings.notifications, {
    customerOrderConfirmation: true,
    customerOrderCompleted: true,
    customerOrderNote: true,
    customerOrderRefund: true,
    customerBackorder: true,
    customerOrderDetails: true,
  });
  assert.deepEqual(initialSettings.templates.customerOrderConfirmation, {
    subject: "",
    additionalContent: "",
  });
  const identity = { name: "Store", from: "store@example.test", replyTo: "support@example.test" };
  assert.equal(
    (
      await operation(
        "tancommerceSaveMailIdentitySettings",
        { identity, expectedVersion: "0" },
        "POST",
      )
    ).status,
    200,
  );
  const configuredNotifications = {
    customerOrderConfirmation: false,
    customerOrderCompleted: true,
    customerOrderNote: false,
    customerOrderRefund: true,
    customerBackorder: false,
    customerOrderDetails: false,
  };
  const configuredTemplates = {
    customerOrderConfirmation: {
      subject: "Thanks {order_number}",
      additionalContent: "Keep this.",
    },
    customerOrderCompleted: { subject: "", additionalContent: "" },
    customerOrderNote: { subject: "", additionalContent: "" },
    customerOrderRefund: { subject: "", additionalContent: "" },
    customerBackorder: { subject: "Backorder {order_number}", additionalContent: "No ETA yet." },
    customerOrderDetails: { subject: "", additionalContent: "" },
  };
  const notificationSave = await operation(
    "tancommerceSaveMailIdentitySettings",
    {
      identity,
      notifications: configuredNotifications,
      templates: configuredTemplates,
      expectedVersion: "1",
    },
    "POST",
  );
  assert.equal(notificationSave.status, 200);
  assert.deepEqual((await notificationSave.json()).result.notifications, configuredNotifications);
  const reloaded = await operation("tancommerceGetMailIdentitySettings");
  assert.deepEqual((await reloaded.json()).result.templates, configuredTemplates);
  await getMailAdapter().send({
    to: "shopper@example.test",
    subject: "Order",
    text: "Test",
    idempotencyKey: "order-1",
  });
  assert.deepEqual(sent, [
    {
      to: "shopper@example.test",
      subject: "Order",
      text: "Test",
      idempotencyKey: "order-1",
      from: '"Store" <store@example.test>',
      replyTo: "support@example.test",
    },
  ]);
  process.stdout.write("Built CMS mail identity checks passed.\n");
} finally {
  setMailAdapter(null);
  await closeStore();
  await rm(directory, { recursive: true, force: true });
}
