import { closeStore, saveAs, systemContext } from "@tanstack/cms-core/server";
import "../src/cms.server.ts";

const context = systemContext("seed isolated generated-storefront external-product fixture");
try {
  await saveAs(context, {
    collection: "product",
    id: "external-product-probe",
    doc: {
      title: "External Product Probe",
      productType: "external",
      externalUrl: "https://seller.example/item",
      externalButtonText: "Buy elsewhere",
      externalPriceEnabled: true,
      externalPriceCents: 1250,
      externalCurrency: "USD",
      published: true,
    },
    create: true,
    publish: true,
  });
} finally {
  await closeStore();
}
