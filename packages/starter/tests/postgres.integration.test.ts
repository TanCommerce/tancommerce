import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  closeStore,
  commitDocument,
  deleteDocument,
  getAs,
  systemContext,
} from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { createStorefrontCms } from "../src/checkout-server.ts";

const connectionString = process.env.TANCOMMERCE_TEST_DATABASE_URL;

it.skipIf(!connectionString)(
  "persists a CMS product across fresh starter instances",
  async () => {
    const first = await mkdtemp(join(tmpdir(), "tancommerce-postgres-first-"));
    const second = await mkdtemp(join(tmpdir(), "tancommerce-postgres-second-"));
    const id = `integration-${randomUUID()}`;
    const options = {
      connectionString,
      migrationConnectionString: process.env.TANCOMMERCE_TEST_DATABASE_URL_UNPOOLED,
    };
    try {
      createStorefrontCms({ dataDir: first, ...options });
      await commitDocument("product", id, { title: "Persistence test", published: true });
      await closeStore();
      createStorefrontCms({ dataDir: second, ...options });
      const product = await getAs(systemContext("verify persistence"), {
        collection: "product",
        id,
        populate: false,
      });
      expect(product).toMatchObject({ doc: { title: "Persistence test" } });
    } finally {
      await deleteDocument("product", id, { purge: true });
      await closeStore();
      await rm(first, { recursive: true, force: true });
      await rm(second, { recursive: true, force: true });
    }
  },
  60_000,
);
