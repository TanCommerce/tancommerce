import { randomUUID } from "node:crypto";
import { commitDocument, getStorage, listAs } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import {
  confirm,
  context,
  getQuoteVersion,
  owner,
  setItem,
  validationExtensions,
} from "./checkout-fixture.ts";

function uninitialized(): void {
  throw new Error("Deferred promise not initialized");
}
function deferred() {
  let release = uninitialized;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}
async function blocked() {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 300);
  });
  return "blocked";
}
async function convertProduct() {
  await commitDocument("product", "mug", {
    title: "Mug",
    productType: "external",
    externalUrl: "https://seller.example/mug",
    published: true,
  });
}

it.skipIf(!process.env.TANCOMMERCE_TEST_POSTGRES_URL)(
  "rejects a new confirmation when conversion commits first",
  async () => {
    expect((await setItem(owner, "sand", 1)).status).toBe(200);
    const version = await getQuoteVersion(owner);
    const entered = deferred();
    const resume = deferred();
    const editing = (await getStorage()).transaction(async () => {
      await convertProduct();
      entered.release();
      await resume.promise;
    });
    await entered.promise;
    const confirming = confirm(owner, version, randomUUID());
    try {
      expect(await Promise.race([confirming.then(() => "confirmed"), blocked()])).toBe("blocked");
    } finally {
      resume.release();
    }
    await editing;
    expect((await confirming).status).toBe(404);
    expect((await listAs(context, { collection: "checkout_attempt" })).items).toHaveLength(0);
  },
  30_000,
);

it.skipIf(!process.env.TANCOMMERCE_TEST_POSTGRES_URL)(
  "serializes conversion after confirmation when confirmation holds the product lock",
  async () => {
    const entered = deferred();
    const resume = deferred();
    let pause = false;
    validationExtensions.push({
      id: "external-race-barrier",
      async validate(input) {
        if (pause && input.stage === "checkout") {
          entered.release();
          await resume.promise;
        }
        return { version: "stable", issues: [] };
      },
    });
    expect((await setItem(owner, "sand", 1)).status).toBe(200);
    const version = await getQuoteVersion(owner);
    pause = true;
    const confirming = confirm(owner, version, randomUUID());
    await entered.promise;
    const editing = convertProduct();
    try {
      expect(await Promise.race([editing.then(() => "edited"), blocked()])).toBe("blocked");
    } finally {
      resume.release();
    }
    expect((await confirming).status).toBe(200);
    await editing;
    expect((await listAs(context, { collection: "checkout_attempt" })).items).toHaveLength(1);
  },
  30_000,
);
