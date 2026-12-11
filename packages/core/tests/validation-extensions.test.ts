import { randomUUID } from "node:crypto";
import { expect, it } from "vite-plus/test";
import {
  confirm,
  getQuoteVersion,
  owner,
  setItem,
  validationExtensions,
} from "./checkout-fixture.ts";

it("rejects invalid cart updates and invalidates reviewed quotes when rules change", async () => {
  let version = "one";
  validationExtensions.push({
    id: "example",
    async validate({ items }) {
      return {
        version,
        issues: items.some((item) => item.quantity > 2)
          ? [{ code: "LIMIT", message: "Limit is two." }]
          : [],
      };
    },
  });
  expect((await setItem(owner, "sand", 3)).status).toBe(409);
  expect((await setItem(owner, "sand", 2)).status).toBe(200);
  const quote = await getQuoteVersion(owner);
  version = "two";
  expect((await confirm(owner, quote, randomUUID())).status).toBe(409);
});
