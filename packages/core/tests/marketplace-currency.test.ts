import { expect, it } from "vite-plus/test";
import {
  confirmShopper,
  getQuoteVersion,
  owner,
  setItem,
  writeVariant,
} from "./checkout-fixture.ts";

it.each(["NGN", "GHS", "KES", "ZAR"])(
  "prices and reserves a server-owned %s cart",
  async (currency) => {
    await writeVariant("local", { currency });
    expect((await setItem(owner, "local", 1)).status).toBe(200);
    expect(await getQuoteVersion(owner)).toHaveLength(64);
    const confirmed = await confirmShopper(owner);
    expect(confirmed.id).toMatch(/^checkout-/);
  },
  20_000,
);
