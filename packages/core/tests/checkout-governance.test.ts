import { randomUUID } from "node:crypto";
import { getAs, listAs, listAudit, listPending, saveDraft } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { confirm, context, getQuoteVersion, owner, setItem } from "./checkout-fixture.ts";

it("stages editorial changes and immediately commits an attributed checkout hold", async () => {
  await saveDraft("product", "mug", { title: "Editorial proposal", published: true });
  const pending = await listPending();
  expect(pending).toHaveLength(1);
  expect(
    (await getAs(context, { collection: "product", id: "mug", staged: false }))?.doc.title,
  ).toBe("Mug");
  await setItem(owner, "sand", 1);
  const version = await getQuoteVersion(owner);
  const requestId = randomUUID();
  const first = await confirm(owner, version, requestId);
  expect(first.status).toBe(200);
  expect(await (await confirm(owner, version, requestId)).json()).toEqual(await first.json());
  expect(await listPending()).toEqual(pending);
  const attempts = (await listAs(context, { collection: "checkout_attempt" })).items;
  expect(attempts).toHaveLength(1);
  expect(attempts[0].doc).toMatchObject({ published: false, shopperKind: "account" });
  expect(await listAudit()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ actor: "tancommerce-checkout" }),
      expect.objectContaining({ actor: "tancommerce-cart" }),
    ]),
  );
}, 20_000);
