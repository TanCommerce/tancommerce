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
    image: "/demo-mug.png",
  });
  if (productExists) {
    const fields = { product, currency: "USD", isActive: true };
    await seedDocument("product_variant", `${product}-sand`, {
      ...fields,
      sku: "DEMO-MUG-SAND",
      priceCents: 2400,
      inventory: 6,
      trackInventory: false,
      stockStatus: "in_stock",
    });
    await seedDocument("product_variant", `${product}-slate`, {
      ...fields,
      sku: "DEMO-MUG-SLATE",
      priceCents: 2600,
      inventory: 0,
      trackInventory: false,
      stockStatus: "out_of_stock",
    });
  }
  for (const item of [
    {
      id: "demo-coffee-dripper",
      title: "Ceramic Coffee Dripper",
      description: "A ceramic dripper for a thoughtful daily brew.",
      image: "/demo-dripper.png",
      sku: "DEMO-DRIPPER",
      priceCents: 3200,
    },
    {
      id: "demo-linen-towel",
      title: "Linen Kitchen Towel",
      description: "A soft, natural linen towel for everyday use.",
      image: "/demo-towel.png",
      sku: "DEMO-TOWEL",
      priceCents: 1800,
    },
    {
      id: "demo-glass-carafe",
      title: "Amber Glass Carafe",
      description: "A warm-toned glass carafe for the table.",
      image: "/demo-carafe.png",
      sku: "DEMO-CARAFE",
      priceCents: 3800,
    },
  ]) {
    const exists = await seedDocument("product", item.id, {
      title: item.title,
      description: item.description,
      image: item.image,
    });
    if (exists) {
      await seedDocument("product_variant", `${item.id}-default`, {
        product: item.id,
        sku: item.sku,
        priceCents: item.priceCents,
        currency: "USD",
        inventory: 8,
        trackInventory: false,
        stockStatus: "in_stock",
        isActive: true,
      });
    }
  }
  process.stdout.write("Demo catalog seed complete. Existing records were preserved.\n");
} finally {
  await closeStore();
}
