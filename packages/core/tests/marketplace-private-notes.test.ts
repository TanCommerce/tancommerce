import { randomUUID } from "node:crypto";
import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { defineCms } from "@tanstack/cms-core";
import { defineCmsDefinition } from "@tanstack/cms-core/definition";
import { closeStore, listAs, systemContext } from "@tanstack/cms-core/server";
import { createPostgresStorage } from "@tanstack/cms-store-postgres";
import { createPglitePool } from "@tanstack/cms-store-postgres/pglite";
import { expect, it, vi } from "vite-plus/test";
import { createTancommerceDefinition, tancommerce } from "../src/index.ts";
import type { MarketplacePrivateNotesConfig } from "../src/types.ts";

it("keeps vendor and product notes private and preserves solved flags", async () => {
  const definition = createTancommerceDefinition({ cart: true });
  const pool = createPglitePool();
  const authorize = vi.fn(
    async ({ session, targetId }: Parameters<MarketplacePrivateNotesConfig["authorize"]>[0]) =>
      session.user?.id === "staff" && ["seller-a", "product-a"].includes(targetId),
  );
  const consumeLegacyVendorNote = vi.fn(() => "Legacy vendor note");
  const listVendorProducts = vi.fn(() => ({ productIds: ["product-a"], total: 1 }));
  defineCms(defineCmsDefinition({ collections: [], plugins: [definition] }), {
    blockTypes: [],
    storage: createPostgresStorage({ pool }),
    events: { dispatch: "manual" },
    plugins: [
      tancommerce({
        definition,
        resolveCartOwner: () => null,
        marketplacePrivateNotes: {
          marketplaceId: "market-a",
          authorize,
          consumeLegacyVendorNote,
          listVendorProducts,
        },
      }),
    ],
    auth: {
      getUser: ({ request }) => {
        const user = request?.headers.get("cookie");
        if (user === "staff") {
          return { id: "staff", name: "Staff", email: "staff@example.test", role: "admin" };
        }
        if (user === "vendor") {
          return { id: "vendor", name: "Vendor", email: "vendor@example.test", role: "editor" };
        }
        return null;
      },
    },
  });
  const origin = "https://store.example";
  function call(name: string, data: object, method: "GET" | "POST", cookie = "staff") {
    const url = new URL("/api/cms/v1/ops/" + name, origin);
    if (method === "GET") {
      url.searchParams.set("input", JSON.stringify(data));
    }
    return createCmsApiHandler()(
      new Request(url, {
        method,
        headers: { cookie, origin, "content-type": "application/json" },
        ...(method === "POST" ? { body: JSON.stringify(data) } : null),
      }),
    );
  }
  const resultSchema = (await import("zod")).z;
  async function result(response: Response) {
    if (!response.ok) {
      throw new Error("Operation failed: " + response.status + " " + (await response.text()));
    }
    return resultSchema
      .object({
        result: resultSchema
          .object({
            id: resultSchema.string(),
            revision: resultSchema.int(),
          })
          .passthrough(),
      })
      .parse(await response.json()).result;
  }
  const target = { targetType: "seller", targetId: "seller-a" };
  try {
    const create = { ...target, requestId: randomUUID(), kind: "note", body: "Private staff note" };
    expect(
      (await call("tancommerceCreateMarketplacePrivateNote", create, "POST", "vendor")).status,
    ).not.toBe(200);
    expect(
      (await call("tancommerceListMarketplacePrivateNotes", target, "GET", "")).status,
    ).not.toBe(200);
    expect(
      (await call("tancommerceMigrateMarketplaceVendorNote", { targetId: "seller-b" }, "POST"))
        .status,
    ).not.toBe(200);
    const migration = await call(
      "tancommerceMigrateMarketplaceVendorNote",
      { targetId: "seller-a" },
      "POST",
    );
    expect(await migration.json()).toMatchObject({ result: { outcome: "migrated" } });
    const replay = await call(
      "tancommerceMigrateMarketplaceVendorNote",
      { targetId: "seller-a" },
      "POST",
    );
    expect(await replay.json()).toMatchObject({ result: { outcome: "already_migrated" } });
    expect(consumeLegacyVendorNote).toHaveBeenCalledTimes(1);
    const migrated = await call("tancommerceListMarketplacePrivateNotes", target, "GET");
    expect(await migrated.json()).toMatchObject({
      result: { notes: [{ source: "migrated", body: "Legacy vendor note" }] },
    });
    const note = await result(
      await call("tancommerceCreateMarketplacePrivateNote", create, "POST"),
    );
    expect(
      await result(await call("tancommerceCreateMarketplacePrivateNote", create, "POST")),
    ).toMatchObject({ id: note.id, revision: 1 });
    expect(
      (
        await call(
          "tancommerceCreateMarketplacePrivateNote",
          { ...create, body: "Different" },
          "POST",
        )
      ).status,
    ).not.toBe(200);
    const edit = await result(
      await call(
        "tancommerceEditMarketplacePrivateNote",
        {
          ...target,
          id: note.id,
          expectedRevision: 1,
          body: "Updated private note",
        },
        "POST",
      ),
    );
    expect(edit.revision).toBe(2);
    expect(
      (
        await call(
          "tancommerceDeleteMarketplacePrivateNote",
          { ...target, id: note.id, expectedRevision: 1 },
          "POST",
        )
      ).status,
    ).not.toBe(200);
    const flag = await result(
      await call(
        "tancommerceCreateMarketplacePrivateNote",
        {
          targetType: "product",
          targetId: "product-a",
          requestId: randomUUID(),
          kind: "flag",
          body: "Quality issue",
        },
        "POST",
      ),
    );
    const flagTarget = {
      targetType: "product",
      targetId: "product-a",
      id: flag.id,
      expectedRevision: 1,
    };
    expect(
      (await call("tancommerceDeleteMarketplacePrivateNote", flagTarget, "POST")).status,
    ).not.toBe(200);
    expect(
      (
        await call(
          "tancommerceSolveMarketplaceRedFlag",
          { ...flagTarget, resolution: "Reviewed" },
          "POST",
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await call(
          "tancommerceEditMarketplacePrivateNote",
          { ...flagTarget, expectedRevision: 2, body: "Changed" },
          "POST",
        )
      ).status,
    ).not.toBe(200);
    const rollup = await call(
      "tancommerceListMarketplaceVendorNoteRollup",
      { sellerId: "seller-a" },
      "GET",
    );
    expect(await rollup.json()).toMatchObject({
      result: { products: [{ productId: "product-a", total: 1, openFlags: 0 }], nextOffset: null },
    });
    expect(
      (await call("tancommerceListMarketplaceVendorNoteRollup", { sellerId: "seller-b" }, "GET"))
        .status,
    ).not.toBe(200);
    expect(listVendorProducts).toHaveBeenCalledTimes(1);
    const list = await call(
      "tancommerceListMarketplacePrivateNotes",
      { targetType: "product", targetId: "product-a" },
      "GET",
    );
    expect(await list.json()).toMatchObject({
      result: {
        total: 1,
        openFlags: 0,
        notes: [{ state: "solved", resolution: "Reviewed", authorId: "staff" }],
      },
    });
    expect(
      (
        await call(
          "tancommerceListMarketplacePrivateNotes",
          { targetType: "seller", targetId: "seller-b" },
          "GET",
        )
      ).status,
    ).not.toBe(200);
    expect(
      (
        await call(
          "tancommerceDeleteMarketplacePrivateNote",
          { ...target, id: note.id, expectedRevision: 2 },
          "POST",
        )
      ).status,
    ).toBe(200);
    expect((await call("tancommerceCreateMarketplacePrivateNote", create, "POST")).status).not.toBe(
      200,
    );
    const audit = await listAs(systemContext("Inspect redacted audit"), {
      collection: "marketplace_audit",
      limit: 100,
    });
    expect(JSON.stringify(audit.items)).not.toContain("Private staff note");
    expect(JSON.stringify(audit.items)).not.toContain("Quality issue");
    expect(audit.items.length).toBeGreaterThanOrEqual(5);
  } finally {
    await closeStore();
    await pool.end();
  }
});
