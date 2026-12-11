import { closeStore, getAs, saveAs, systemContext } from "@tanstack/cms-core/server";
import "../src/cms.server.ts";

const context = systemContext("seed isolated generated-storefront privacy fixtures");
const fixtures = [
  {
    collection: "cart",
    id: "privacy-cart-probe",
    doc: { items: [], published: false },
  },
  {
    collection: "order",
    id: "privacy-order-probe",
    doc: {
      orderNumber: "PRIVATE-PROBE",
      checkoutAttemptId: "private-checkout-probe",
      amount: 2900,
      currency: "USD",
      stripePaymentIntentId: "pi_privateprobe",
      items: [],
      fulfillmentStatus: "exception",
      status: "paid",
      paymentStatus: "paid",
      published: false,
    },
  },
];

try {
  for (const fixture of fixtures) {
    await saveAs(context, { ...fixture, create: true });
    if (!(await getAs(context, { collection: fixture.collection, id: fixture.id }))) {
      throw new Error(`Privacy fixture was not created: ${fixture.collection}`);
    }
  }
} finally {
  await closeStore();
}
