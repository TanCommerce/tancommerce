import { CmsError, defineOp } from "@tanstack/cms-core";
import { z } from "zod";
import type { ResolveCartOwner, TanCommerceOptions } from "./types.ts";
import { requireAccountShopper } from "./shopper-account.ts";
import {
  shopperAddressBookSchema,
  shopperAddressKindSchema,
  shopperAddressSchema,
} from "./shopper-address.ts";

const emptyInput = z.strictObject({});
const saveInput = z.strictObject({
  kind: shopperAddressKindSchema,
  address: shopperAddressSchema.nullable(),
});

function unavailableAddressStore() {
  return new CmsError("Saved shopper addresses are not configured by this host.", "NOT_CONFIGURED");
}

export function shopperAddressOps(
  resolveOwner: ResolveCartOwner,
  resolveKind: TanCommerceOptions["resolveShopperKind"],
  addressBook: TanCommerceOptions["shopperAddresses"],
  nativeShippingStore?: string,
) {
  async function readLegacy(shopper: { owner: string; request: Request }) {
    try {
      return addressBook
        ? shopperAddressBookSchema.parse(await addressBook.read(shopper))
        : { billing: null, shipping: null };
    } catch {
      throw new CmsError("Saved shopper addresses are unavailable.", "INTERNAL");
    }
  }

  const shippingInput = (store: string, shopper: { owner: string; request: Request }) => ({
    store,
    owner: shopper.owner,
    readLegacy: async () => (await readLegacy(shopper)).shipping,
  });
  return [
    defineOp({
      name: "tancommerceGetMyAddresses",
      method: "GET",
      access: "public",
      description: "Read the current signed-in shopper's billing and shipping addresses.",
      input: emptyInput,
      async run(_input, context) {
        const shopper = await requireAccountShopper(context, resolveOwner, resolveKind);
        if (!addressBook && !nativeShippingStore) {
          return { configured: false, billing: null, shipping: null };
        }
        const addresses = await readLegacy(shopper);
        if (!nativeShippingStore) {
          return { configured: true, ...addresses };
        }
        const { readShippingAddressBook } = await import("./shopper-shipping-address-book.ts");
        const book = await readShippingAddressBook({
          store: nativeShippingStore,
          owner: shopper.owner,
          readLegacy: async () => addresses.shipping,
        });
        return {
          configured: true,
          billingConfigured: Boolean(addressBook),
          billing: addresses.billing,
          shipping: book.addresses.find(({ id }) => id === book.defaultId)?.address ?? null,
        };
      },
    }),
    defineOp({
      name: "tancommerceSaveMyAddress",
      method: "POST",
      access: "public",
      description: "Save or clear one address belonging to the current signed-in shopper.",
      input: saveInput,
      async run({ kind, address }, context) {
        const shopper = await requireAccountShopper(context, resolveOwner, resolveKind);
        if (kind === "shipping" && nativeShippingStore) {
          const { mutateShippingAddressBook } = await import("./shopper-shipping-address-book.ts");
          await mutateShippingAddressBook(shippingInput(nativeShippingStore, shopper), {
            action: "legacy-save",
            address,
          });
          return { saved: true };
        }
        if (!addressBook) {
          throw unavailableAddressStore();
        }
        try {
          await addressBook.save({ request: shopper.request, owner: shopper.owner, kind, address });
        } catch {
          throw new CmsError("Saved shopper address could not be updated.", "INTERNAL");
        }
        return { saved: true };
      },
    }),
    ...(nativeShippingStore
      ? ([
          defineOp({
            name: "tancommerceListMyShippingAddresses",
            method: "GET",
            access: "public",
            description: "Read saved shipping addresses and the current default.",
            input: emptyInput,
            async run(_input, context) {
              const shopper = await requireAccountShopper(context, resolveOwner, resolveKind);
              const { readShippingAddressBook } =
                await import("./shopper-shipping-address-book.ts");
              return readShippingAddressBook(shippingInput(nativeShippingStore, shopper));
            },
          }),
          defineOp({
            name: "tancommerceSaveMyShippingAddress",
            method: "POST",
            access: "public",
            description:
              "Add or update an owned shipping address and optionally make it the default.",
            input: z.strictObject({
              id: z.uuid().optional(),
              address: shopperAddressSchema,
              makeDefault: z.boolean().default(false),
            }),
            async run(input, context) {
              const shopper = await requireAccountShopper(context, resolveOwner, resolveKind);
              const { mutateShippingAddressBook } =
                await import("./shopper-shipping-address-book.ts");
              return mutateShippingAddressBook(shippingInput(nativeShippingStore, shopper), {
                ...input,
                action: "save",
              });
            },
          }),
          defineOp({
            name: "tancommerceDeleteMyShippingAddress",
            method: "POST",
            access: "public",
            description: "Delete an owned shipping address and clear it if it was the default.",
            input: z.strictObject({ id: z.uuid() }),
            async run(input, context) {
              const shopper = await requireAccountShopper(context, resolveOwner, resolveKind);
              const { mutateShippingAddressBook } =
                await import("./shopper-shipping-address-book.ts");
              return mutateShippingAddressBook(shippingInput(nativeShippingStore, shopper), {
                ...input,
                action: "delete",
              });
            },
          }),
          defineOp({
            name: "tancommerceUseMyShippingAddress",
            method: "POST",
            access: "public",
            description: "Apply a saved address's destination to the shopper's checkout.",
            input: z.strictObject({ id: z.uuid() }),
            async run({ id }, context) {
              const shopper = await requireAccountShopper(context, resolveOwner, resolveKind);
              const { readShippingAddressBook } =
                await import("./shopper-shipping-address-book.ts");
              const book = await readShippingAddressBook(
                shippingInput(nativeShippingStore, shopper),
              );
              const entry = book.addresses.find((address) => address.id === id);
              if (!entry) {
                throw new CmsError("Saved shipping address not found.", "NOT_FOUND");
              }
              const { checkoutDestinationSchema } = await import("./checkout-destination.ts");
              const { updateCheckoutDestination } = await import("./cart-store.ts");
              const { country, region, postcode, city } = entry.address;
              const destination = checkoutDestinationSchema.parse({
                country,
                region,
                postcode,
                city,
              });
              return updateCheckoutDestination(nativeShippingStore, shopper.owner, destination);
            },
          }),
          defineOp({
            name: "tancommerceSetDefaultShippingAddress",
            method: "POST",
            access: "public",
            description: "Choose or clear the default shipping address for the signed-in shopper.",
            input: z.strictObject({ id: z.uuid().nullable() }),
            async run(input, context) {
              const shopper = await requireAccountShopper(context, resolveOwner, resolveKind);
              const { mutateShippingAddressBook } =
                await import("./shopper-shipping-address-book.ts");
              return mutateShippingAddressBook(shippingInput(nativeShippingStore, shopper), {
                ...input,
                action: "default",
              });
            },
          }),
        ] as const)
      : []),
  ] as const;
}
