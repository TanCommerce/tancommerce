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
  getAs,
  getStorage,
  publicContext,
  runEventDispatch,
  verifyWebhookSignature,
} from "@tanstack/cms-core/server";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { createPostgresStorage } from "@tanstack/cms-store-postgres";
import { expect, it, vi } from "vite-plus/test";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";
import type { ManagedWebhooksOptions } from "../src/index.ts";
import { managedWebhookSettingsId } from "../src/managed-webhooks.ts";

const call = (name: string, input?: object, staff = true) =>
  createCmsApiHandler()(
    new Request(`https://store.example.test/api/cms/v1/ops/${name}`, {
      method: input ? "POST" : "GET",
      headers: {
        ...(staff ? { cookie: "staff=yes" } : null),
        ...(input
          ? { origin: "https://store.example.test", "content-type": "application/json" }
          : null),
      },
      body: input ? JSON.stringify(input) : undefined,
    }),
  );

it("manages private subscriptions and delivers only authorized events with the current secret", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "tc-managed-webhooks-"));
  const id = randomUUID();
  const secret1 = "a".repeat(32);
  const secret2 = "b".repeat(32);
  const send = vi.fn(async (_input: Parameters<ManagedWebhooksOptions["send"]>[0]) => ({
    status: 204,
  }));
  const authorizeDelivery = vi.fn(
    async ({ resourceId }: Parameters<ManagedWebhooksOptions["authorizeDelivery"]>[0]) =>
      resourceId === "allowed",
  );
  const recordAttempt = vi.fn(
    async (_input: Parameters<ManagedWebhooksOptions["recordAttempt"]>[0]) => {},
  );
  const options: ManagedWebhooksOptions = {
    send,
    recordAttempt,
    authorizeDelivery,
    async resolveSecret({ storeId, subscriptionId, secretRef }) {
      if (storeId !== "tancommerce" || subscriptionId !== id) {
        throw new Error("Denied");
      }
      if (secretRef === "vault/one") {
        return secret1;
      }
      if (secretRef === "vault/two") {
        return secret2;
      }
      throw new Error("Unknown reference");
    },
  };
  try {
    const definition = createTancommerceDefinition({ cart: true });
    const connectionString = process.env.TANCOMMERCE_TEST_POSTGRES_URL;
    defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
      blockTypes: [],
      dataDir,
      events: { dispatch: "manual" },
      storage: connectionString
        ? createPostgresStorage({
            connectionString,
            prefix: `tc_${randomUUID().replaceAll("-", "").slice(0, 16)}_`,
          })
        : createPgliteStorage,
      auth: {
        getUser: ({ request }) =>
          request.headers.get("cookie") === "staff=yes"
            ? { id: "staff", name: "Staff", email: "staff@example.test", role: "admin" }
            : null,
      },
      plugins: [
        tancommerce({ definition, resolveCartOwner: () => null, managedWebhooks: options }),
      ],
    });
    const save = (input: object, staff = true) =>
      call("tancommerceSaveWebhookSubscription", input, staff);
    const config = {
      id,
      url: "https://receiver.example.test/hooks",
      topics: ["product.created", "product.updated"],
      enabled: true,
      secretRef: "vault/one",
      expectedVersion: 0,
    };
    expect((await call("tancommerceGetWebhookSubscriptions", undefined, false)).status).toBe(403);
    expect((await save(config, false)).status).toBe(403);
    expect((await save({ ...config, url: "https://127.0.0.1/hook" })).status).toBe(400);
    expect((await save({ ...config, topics: ["customer.created"] })).status).toBe(400);
    expect((await save({ ...config, secretRef: "vault/missing" })).status).toBeGreaterThanOrEqual(
      400,
    );
    const created = await save(config);
    expect(created.status, await created.clone().text()).toBe(200);
    const responseText = await created.text();
    expect(responseText).not.toMatch(/vault\/one|a{32}/);
    expect((await save(config)).status).toBe(409);
    const stored = await (
      await getStorage()
    ).getDocument("webhook_subscriptions", managedWebhookSettingsId("tancommerce"));
    expect(JSON.stringify(stored)).not.toContain(secret1);
    expect(
      await getAs(publicContext(), {
        collection: "webhook_subscriptions",
        id: managedWebhookSettingsId("tancommerce"),
      }).catch(() => null),
    ).toBeNull();
    await commitDocument("product", "allowed", { title: "Allowed", published: true });
    await commitDocument("product", "denied", { title: "Denied", published: true });
    await runEventDispatch();
    expect(send).toHaveBeenCalledTimes(1);
    const verify = (secret: string, index: number) => {
      const request = send.mock.calls[index]?.[0];
      if (!request) {
        throw new Error("Missing request");
      }
      return verifyWebhookSignature({
        secret,
        body: request.body,
        timestamp: request.headers["x-tancommerce-webhook-timestamp"] ?? null,
        signature: request.headers["x-tancommerce-webhook-signature"] ?? null,
      });
    };
    expect(await verify(secret1, 0)).toBe(true);
    expect((await save({ ...config, expectedVersion: 1, secretRef: "vault/two" })).status).toBe(
      200,
    );
    await commitDocument("product", "allowed", { title: "Changed", published: true });
    await runEventDispatch();
    expect(send).toHaveBeenCalledTimes(2);
    expect(await verify(secret2, 1)).toBe(true);
    expect(
      (await save({ ...config, expectedVersion: 2, secretRef: undefined, enabled: false })).status,
    ).toBe(200);
    await commitDocument("product", "allowed", { title: "Disabled", published: true });
    await runEventDispatch();
    expect(send).toHaveBeenCalledTimes(2);
    expect(recordAttempt).toHaveBeenCalledTimes(2);
    expect(authorizeDelivery).toHaveBeenCalledWith(
      expect.objectContaining({ storeId: "tancommerce", subscriptionId: id, resourceId: "denied" }),
    );
  } finally {
    await closeStore();
    await rm(dataDir, { recursive: true, force: true });
  }
}, 30_000);
