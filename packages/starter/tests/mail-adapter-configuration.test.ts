import { afterEach, expect, it } from "vite-plus/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeStore } from "@tanstack/cms-core/server";
import { getMailAdapter, setMailAdapter } from "tancommerce";
import { createStorefrontCms } from "../src/checkout-server.ts";

let dataDir: string | undefined;

afterEach(async () => {
  await closeStore();
  setMailAdapter(null);
  if (dataDir) {
    await rm(dataDir, { recursive: true, force: true });
    dataDir = undefined;
  }
});

it("accepts a server-owned mail adapter during starter CMS initialization", async () => {
  dataDir = await mkdtemp(join(tmpdir(), "tancommerce-mail-adapter-"));
  const adapter = {
    async send() {
      return { id: "mail-test" };
    },
  };
  createStorefrontCms({ dataDir, mailAdapter: adapter });

  expect(getMailAdapter()).not.toBe(adapter);
  await expect(
    getMailAdapter().send({ to: "shopper@example.test", subject: "Test", text: "Test" }),
  ).resolves.toEqual({ id: "mail-test" });
});
