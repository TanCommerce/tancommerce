import { getCmsConfig } from "@tanstack/cms-core";
import {
  accessContext,
  commitDocument,
  getAs,
  listAs,
  systemContext,
} from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { createCartOps } from "../src/cart.ts";
import { createTancommerceDefinition } from "../src/plugin/definition.ts";
import {
  admin,
  deniedStaff,
  offlineStaffAuthorization,
  operation,
  otherShopper,
  owner,
} from "./offline-payment-fixture.ts";
import { offlinePaymentSettingsCollection } from "../src/collections/index.ts";

const privateCollections = ["offline_payment_settings", "offline_payment_receipt"] as const;

it("includes private offline collections only with checkout and operations only when configured", () => {
  expect(createTancommerceDefinition().collections?.map(({ name }) => name)).not.toEqual(
    expect.arrayContaining([...privateCollections]),
  );
  expect(createTancommerceDefinition({ cart: true }).collections?.map(({ name }) => name)).toEqual(
    expect.arrayContaining([...privateCollections]),
  );
  expect(
    createCartOps("tancommerce", () => null, true).some(({ name }) =>
      name.includes("OfflinePayment"),
    ),
  ).toBe(false);
});

it("keeps settings and receipts private from generic collection operations", async () => {
  const config = getCmsConfig();
  const system = systemContext("seed private offline-payment access test records");

  for (const collection of privateCollections) {
    const definition = config.collections[collection];
    expect(definition, `${collection} must be registered with checkout`).toBeDefined();
    expect(definition?.access).toMatchObject({
      read: [],
      write: [],
      create: [],
      update: [],
      publish: [],
      delete: [],
    });

    const fixtureDocument =
      collection === "offline_payment_settings"
        ? {
            storeKey: "tancommerce",
            method: "bank_transfer",
            enabled: true,
            title: "Bank transfer",
            description: "Pay by bank transfer",
            instructions: "Use the order number as the transfer reference.",
            bankAccounts: [
              {
                accountName: "Private Merchant",
                accountNumber: "12345678",
                bankName: "Fixture Bank",
              },
            ],
            allowedShippingMethodIds: [],
            allowVirtualOrders: false,
            revision: 1,
          }
        : {
            orderId: "offline-order",
            checkoutAttemptId: "checkout-attempt",
            method: "bank_transfer",
            outcome: "cleared",
            amount: 2500,
            currency: "USD",
            actorId: "offline-admin",
            recordedAt: new Date().toISOString(),
            requestId: "00000000-0000-4000-8000-000000000001",
          };
    await commitDocument(collection, "offline-test", fixtureDocument);
    expect(await getAs(system, { collection, id: "offline-test" })).not.toBeNull();
    expect((await listAs(system, { collection })).items).toHaveLength(1);

    for (const token of [undefined, owner, otherShopper, admin, deniedStaff]) {
      const direct = await operation("get", { token, input: { collection, id: "offline-test" } });
      expect(direct.status).toBe(200);
      expect(await direct.json()).toEqual({ result: null });

      const listed = await operation("list", { token, input: { collection } });
      expect(listed.status).toBe(200);
      expect(await listed.json()).toMatchObject({ result: { items: [], total: 0 } });
    }

    const agent = accessContext({
      agent: "mcp",
      mode: "edit",
      session: {
        isAuthenticated: true,
        isAdmin: true,
        role: "admin",
        user: { id: "offline-agent", role: "admin" },
        permissions: ["content.read"],
        scope: { collections: [...privateCollections] },
      },
    });
    expect(await getAs(agent, { collection, id: "offline-test" })).toBeNull();
    expect((await listAs(agent, { collection })).items).toHaveLength(0);

    const attemptedPublish = await operation("save", {
      token: admin,
      method: "POST",
      input: {
        collection,
        id: "offline-test",
        create: true,
        publish: true,
        doc: { published: true },
      },
    });
    expect(attemptedPublish.status).not.toBe(200);
  }
});

it("lets only host-authorized staff read and save offline method settings", async () => {
  offlineStaffAuthorization.mockResolvedValue(true);
  const initial = await operation("tancommerceGetOfflinePaymentSettings", {
    token: admin,
    input: { method: "bank_transfer" },
  });
  expect(initial.status).toBe(200);
  expect(await initial.json()).toMatchObject({
    result: {
      method: "bank_transfer",
      settings: { enabled: false, revision: 0 },
    },
  });

  const saved = await operation("tancommerceSaveOfflinePaymentSettings", {
    token: admin,
    method: "POST",
    input: {
      method: "bank_transfer",
      settings: {
        enabled: true,
        title: "Bank transfer",
        description: "Transfer the total due",
        instructions: "Use the order number as your reference.",
        bankAccounts: [
          { accountName: "Store", accountNumber: "12345678", bankName: "Fixture Bank" },
        ],
        allowedShippingMethodIds: [],
        expectedRevision: 0,
      },
    },
  });
  expect(saved.status).toBe(200);
  expect(await saved.json()).toMatchObject({
    result: {
      method: "bank_transfer",
      settings: { enabled: true, revision: 1 },
    },
  });
});

it("denies missing, shopper, and ungranted staff contexts without exposing settings", async () => {
  offlineStaffAuthorization.mockResolvedValue(false);
  for (const token of [undefined, owner, otherShopper, deniedStaff]) {
    const response = await operation("tancommerceGetOfflinePaymentSettings", {
      token,
      input: { method: "bank_transfer" },
    });
    expect(response.status).not.toBe(200);
    expect(await response.text()).not.toContain("12345678");

    const save = await operation("tancommerceSaveOfflinePaymentSettings", {
      token,
      method: "POST",
      input: {
        method: "bank_transfer",
        settings: {
          enabled: true,
          title: "Attacker",
          description: "Attacker",
          instructions: "Attacker",
          bankAccounts: [
            { accountName: "Store", accountNumber: "12345678", bankName: "Fixture Bank" },
          ],
          allowedShippingMethodIds: [],
          expectedRevision: 0,
        },
      },
    });
    expect(save.status).not.toBe(200);
  }
  expect(offlineStaffAuthorization).toHaveBeenCalledTimes(2);
  expect(offlineStaffAuthorization.mock.calls.map(([input]) => input.action)).toEqual([
    "read_settings",
    "write_settings",
  ]);
  expect(
    offlineStaffAuthorization.mock.calls.every(
      ([input]) => input.session.user?.id === "offline-denied",
    ),
  ).toBe(true);
});

it("validates method-specific settings and rejects stale revisions without losing plain text", async () => {
  offlineStaffAuthorization.mockResolvedValue(true);
  for (const method of ["bank_transfer", "cheque", "cod"] as const) {
    const initial = await operation("tancommerceGetOfflinePaymentSettings", {
      token: admin,
      input: { method },
    });
    expect(await initial.json()).toMatchObject({
      result: { method, settings: { enabled: false, revision: 0 } },
    });
  }

  const invalidBank = await operation("tancommerceSaveOfflinePaymentSettings", {
    token: admin,
    method: "POST",
    input: {
      method: "bank_transfer",
      settings: {
        enabled: true,
        title: "Bank transfer",
        description: "Transfer the total due",
        instructions: "Use the order number.",
        bankAccounts: [],
        allowedShippingMethodIds: [],
        expectedRevision: 0,
      },
    },
  });
  expect(invalidBank.status).toBe(400);

  const unknownField = await operation("tancommerceSaveOfflinePaymentSettings", {
    token: admin,
    method: "POST",
    input: {
      method: "cheque",
      storeKey: "attacker-store",
      settings: {
        enabled: true,
        title: "Cheque",
        description: "",
        instructions: "",
        allowedShippingMethodIds: [],
        allowVirtualOrders: true,
        expectedRevision: 0,
      },
    },
  });
  expect(unknownField.status).toBe(400);

  const instructions = "<script>alert('x')</script> Pay the invoice.";
  const save = await operation("tancommerceSaveOfflinePaymentSettings", {
    token: admin,
    method: "POST",
    input: {
      method: "cheque",
      settings: {
        enabled: true,
        title: "Cheque",
        description: "Payment by cheque",
        instructions,
        allowedShippingMethodIds: [],
        expectedRevision: 0,
      },
    },
  });
  expect(save.status).toBe(200);
  expect(await save.json()).toMatchObject({
    result: { settings: { instructions, revision: 1 } },
  });

  const stale = await operation("tancommerceSaveOfflinePaymentSettings", {
    token: admin,
    method: "POST",
    input: {
      method: "cheque",
      settings: {
        enabled: false,
        title: "Cheque",
        description: "",
        instructions: "",
        allowedShippingMethodIds: [],
        expectedRevision: 0,
      },
    },
  });
  expect(stale.status).toBe(409);
  expect(
    await (
      await operation("tancommerceGetOfflinePaymentSettings", {
        token: admin,
        input: { method: "cheque" },
      })
    ).json(),
  ).toMatchObject({
    result: { settings: { enabled: true, instructions, revision: 1 } },
  });
});

it("fails closed when the host authorization callback is unavailable", async () => {
  offlineStaffAuthorization.mockRejectedValue(new Error("private grant failure"));
  const response = await operation("tancommerceSaveOfflinePaymentSettings", {
    token: admin,
    method: "POST",
    input: {
      method: "cheque",
      settings: {
        enabled: true,
        title: "Cheque",
        description: "",
        instructions: "",
        allowedShippingMethodIds: [],
        expectedRevision: 0,
      },
    },
  });
  expect(response.status).toBe(500);
  expect(await response.text()).not.toContain("private grant failure");
  expect(
    (
      await listAs(systemContext("verify failed staff grant did not persist"), {
        collection: offlinePaymentSettingsCollection.name,
      })
    ).items,
  ).toHaveLength(0);
});
