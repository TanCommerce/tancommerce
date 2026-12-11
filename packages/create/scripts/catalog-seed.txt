import {
  closeStore,
  getAs,
  isCmsError,
  readTrashedDocument,
  saveAs,
  systemContext,
} from "@tanstack/cms-core/server";
import "../src/cms.server.ts";

const context = systemContext("seed the TanCommerce demo catalog");
const product = "demo-stoneware-mug";

async function seedDocument(
  collection: string,
  id: string,
  fields: Record<string, string | number | boolean>,
) {
  if (await readTrashedDocument(collection, id)) {
    return false;
  }

  try {
    await saveAs(context, { collection, id, create: true, doc: { ...fields, published: true } });
    return true;
  } catch (error) {
    if (!isCmsError(error) || error.code !== "CONFLICT") {
      throw error;
    }
    if (await getAs(context, { collection, id, populate: false })) {
      return true;
    }
    if (await readTrashedDocument(collection, id)) {
      return false;
    }
    throw error;
  }
}

try {
  const productExists = await seedDocument("product", product, {
    title: "Stoneware Mug",
    description: "A glazed stoneware mug available in two finishes.",
  });
  if (productExists) {
    const fields = { product, currency: "USD", isActive: true };
    await seedDocument("product_variant", `${product}-sand`, {
      ...fields,
      sku: "DEMO-MUG-SAND",
      priceCents: 2400,
      inventory: 6,
    });
    await seedDocument("product_variant", `${product}-slate`, {
      ...fields,
      sku: "DEMO-MUG-SLATE",
      priceCents: 2600,
      inventory: 0,
    });
  }
  process.stdout.write("Demo catalog seed complete. Existing records were preserved.\n");
} finally {
  await closeStore();
}
