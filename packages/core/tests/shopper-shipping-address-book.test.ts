import { expect, it, vi } from "vite-plus/test";
import { shopperAddressOps } from "../src/shopper-address-ops.ts";
import { shopperPrivacyOps } from "../src/shopper-privacy-ops.ts";
import type { CmsOpContext } from "@tanstack/cms-core";
import { listAs, publicContext } from "@tanstack/cms-core/server";
import "./checkout-fixture.ts";

const legacy = {
  firstName: "Alex",
  lastName: "Example",
  address1: "1 Market Road",
  city: "Lagos",
  country: "NG",
};
const second = { ...legacy, address1: "2 Market Road" };
const resolveOwner = (request: Request) => request.headers.get("shopper");
const resolveKind = (request: Request) => (request.headers.has("shopper") ? "account" : "guest");

function session(owner?: string): CmsOpContext {
  return {
    actor: "api",
    request: new Request("https://shop.example.test", {
      headers: owner ? { shopper: owner } : {},
    }),
    access: publicContext(),
    session: { isAuthenticated: false, isAdmin: false, permissions: [], role: null, user: null },
  };
}

it("migrates legacy shipping, isolates owners, and exports the current address book", async () => {
  const adapter = {
    read: vi.fn(async ({ owner }: { owner: string }) => ({
      billing: owner === "first" ? { ...legacy, address1: "Billing Road" } : null,
      shipping: owner === "first" ? legacy : null,
    })),
    save: vi.fn(),
  };
  const [get, oldSave, list, save, remove, apply, setDefault] = shopperAddressOps(
    resolveOwner,
    resolveKind,
    adapter,
    "tancommerce",
  );
  if (!list || !save || !remove || !apply || !setDefault) {
    throw new Error("Native address operations are missing.");
  }
  const first = session("first");
  const other = session("other");
  await expect(list.run({}, session())).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  const previous = await list.run({}, first);
  expect(previous.addresses).toEqual([{ id: previous.defaultId, address: legacy }]);
  const added = await save.run({ address: second, makeDefault: true }, first);
  expect(added.addresses).toHaveLength(2);
  const addedId = added.defaultId;
  if (!addedId || !previous.defaultId) {
    throw new Error("Address defaults are missing.");
  }
  await expect(remove.run({ id: addedId }, other)).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(
    save.run({ id: addedId, address: legacy, makeDefault: false }, other),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(setDefault.run({ id: addedId }, other)).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect(await list.run({}, other)).toEqual({ addresses: [], defaultId: null });

  await expect(apply.run({ id: addedId }, other)).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(apply.run({ id: addedId }, first)).resolves.toMatchObject({
    checkoutDestination: { country: "NG", city: "Lagos" },
  });
  await expect(get.run({}, first)).resolves.toMatchObject({ shipping: second });
  const exportOp = shopperPrivacyOps("tancommerce", resolveOwner, resolveKind, adapter, true)[0];
  const exported = await exportOp.run({ limit: 1 }, first);
  expect(exported.addresses).toMatchObject({
    shipping: second,
    savedShipping: added,
  });
  await oldSave.run({ address: { ...second, city: "Abuja" }, kind: "shipping" }, first);
  expect(adapter.save).not.toHaveBeenCalled();
  const defaultSet = await setDefault.run({ id: previous.defaultId }, first);
  expect(defaultSet.defaultId).toBe(previous.defaultId);
  const removed = await remove.run({ id: previous.defaultId }, first);
  expect(removed.defaultId).toBeNull();
  await remove.run({ id: addedId }, first);
  expect(await list.run({}, first)).toEqual({ addresses: [], defaultId: null });
  expect(
    (await listAs(publicContext(), { collection: "shopper_shipping_address_book" })).items,
  ).toEqual([]);
}, 20_000);

it("does not lose concurrent writes and enforces the ten-address cap", async () => {
  const [, , list, save] = shopperAddressOps(resolveOwner, resolveKind, undefined, "tancommerce");
  if (!list || !save) {
    throw new Error("Native address operations are missing.");
  }
  const owner = session("owner");
  await Promise.all([
    save.run({ address: legacy, makeDefault: false }, owner),
    save.run({ address: second, makeDefault: true }, owner),
  ]);
  expect((await list.run({}, owner)).addresses).toHaveLength(2);
  for (let i = 2; i < 10; i++) {
    await save.run(
      { address: { ...legacy, address1: `${i + 1} Market Road` }, makeDefault: false },
      owner,
    );
  }
  await expect(save.run({ address: legacy, makeDefault: false }, owner)).rejects.toMatchObject({
    code: "CONFLICT",
  });
  expect((await list.run({}, owner)).addresses).toHaveLength(10);
}, 20_000);
