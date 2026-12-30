import { CmsError, defineOp } from "@tanstack/cms-core";
import type { CmsOpContext } from "@tanstack/cms-core";
import { commitDocument, getStorage, systemContext } from "@tanstack/cms-core/server";
import type { IndexedDocumentRecord } from "@tanstack/cms-core/storage";
import { z } from "zod";
import { checkoutDestinationSchema } from "./checkout-destination.ts";
import { storeSettingsCollection } from "./collections/index.ts";
import {
  loadStoreTaxSettingsPolicy,
  STORE_PRICE_DISPLAY_SUFFIX_SETTING_ID,
  STORE_PRICE_DISPLAY_SUFFIX_SETTING_KEY,
  STORE_PRICES_INCLUDE_TAX_SETTING_ID,
  STORE_PRICES_INCLUDE_TAX_SETTING_KEY,
  STORE_SHOP_TAX_ADDRESS_SETTING_ID,
  STORE_SHOP_TAX_ADDRESS_SETTING_KEY,
  STORE_TAX_ENABLED_SETTING_ID,
  STORE_TAX_ENABLED_SETTING_KEY,
  STORE_TAX_CALCULATION_BASED_ON_SETTING_ID,
  STORE_TAX_CALCULATION_BASED_ON_SETTING_KEY,
  STORE_TAX_DISPLAY_CART_SETTING_ID,
  STORE_TAX_DISPLAY_CART_SETTING_KEY,
  STORE_TAX_DISPLAY_SHOP_SETTING_ID,
  STORE_TAX_DISPLAY_SHOP_SETTING_KEY,
  STORE_TAX_ROUND_AT_SUBTOTAL_SETTING_ID,
  STORE_TAX_ROUND_AT_SUBTOTAL_SETTING_KEY,
  STORE_TAX_TOTAL_DISPLAY_SETTING_ID,
  STORE_TAX_TOTAL_DISPLAY_SETTING_KEY,
} from "./store-checkout-tax-policy.server.ts";
import {
  priceDisplaySuffixSchema,
  taxPriceDisplaySchema,
  taxTotalDisplaySchema,
} from "./tax-display.ts";

const readInput = z.strictObject({});
const saveInput = z.strictObject({
  enabled: z.boolean().optional(),
  calculationBasedOn: z.enum(["shipping", "billing", "base"]),
  shopTaxAddress: checkoutDestinationSchema.nullable(),
  priceBasis: z.enum(["exclusive", "inclusive"]),
  rounding: z.enum(["line", "subtotal"]),
  taxDisplayShop: taxPriceDisplaySchema,
  taxDisplayCart: taxPriceDisplaySchema,
  taxTotalDisplay: taxTotalDisplaySchema,
  priceDisplaySuffix: priceDisplaySuffixSchema,
  expectedVersion: z.string().min(1).max(2048),
});
const writeContext = systemContext("save authorized private store tax settings");

type StoreSettingRecord = Pick<IndexedDocumentRecord, "doc" | "deletedAt"> | null;

function revisionOf(record: StoreSettingRecord) {
  if (!record) {
    return 0;
  }
  const revision = z.int().nonnegative().safe().safeParse(record.doc._revision);
  if (!revision.success) {
    throw new CmsError("Store tax configuration is invalid.", "CONFLICT", {
      reason: "STORE_CHECKOUT_TAX_POLICY_INVALID",
    });
  }
  return revision.data;
}

async function requireStaff(context: CmsOpContext, action: "read" | "update") {
  const { request, session } = context;
  if (
    !request ||
    !["api", "human"].includes(context.actor) ||
    session.agent ||
    !session.isAuthenticated ||
    !session.user?.id ||
    !session.role ||
    session.scope?.apiKeyId ||
    session.scope?.collections
  ) {
    throw new CmsError(
      "Store tax settings require an authenticated CMS staff session.",
      "FORBIDDEN",
    );
  }
  const { assertCollectionAccess } = await import("@tanstack/cms-core/server");
  assertCollectionAccess(session, storeSettingsCollection.name, action);
  return session.user.id;
}

function toAdminSettings(policy: Awaited<ReturnType<typeof loadStoreTaxSettingsPolicy>>) {
  return {
    enabled: policy.enabled,
    calculationBasedOn: policy.calculationBasedOn,
    shopTaxAddress: policy.shopTaxAddress ?? null,
    priceBasis: policy.priceBasis,
    rounding: policy.rounding,
    taxDisplayShop: policy.taxDisplayShop,
    taxDisplayCart: policy.taxDisplayCart,
    taxTotalDisplay: policy.taxTotalDisplay,
    priceDisplaySuffix: policy.priceDisplaySuffix,
    version: policy.settingsVersion,
    checkoutReady:
      !policy.enabled || policy.calculationBasedOn !== "base" || Boolean(policy.shopTaxAddress),
  };
}

export function taxSettingsOps() {
  return [
    defineOp({
      name: "tancommerceGetTaxSettings",
      method: "GET",
      access: "public",
      description: "Read private store tax display and calculation settings as CMS staff.",
      input: readInput,
      async run(_input, context) {
        await requireStaff(context, "read");
        return toAdminSettings(await loadStoreTaxSettingsPolicy());
      },
    }),
    defineOp({
      name: "tancommerceSaveTaxSettings",
      method: "POST",
      access: "public",
      description: "Save private store tax display and calculation settings as CMS staff.",
      input: saveInput,
      async run(input, context) {
        const actor = await requireStaff(context, "update");
        const storage = await getStorage();
        if (
          storage.readOnly ||
          storage.transactionMode === "batch" ||
          storage.transactionMode === "composite"
        ) {
          throw new CmsError(
            "Store tax settings require writable atomic storage.",
            "NOT_CONFIGURED",
          );
        }

        return storage.transaction(async (transaction) => {
          if (!transaction.lockCollection) {
            throw new CmsError("Store tax settings require collection locks.", "NOT_CONFIGURED");
          }
          await transaction.lockCollection(storeSettingsCollection.name);
          const current = await loadStoreTaxSettingsPolicy(transaction);
          if (current.settingsVersion !== input.expectedVersion) {
            throw new CmsError("Store tax settings changed. Reload and try again.", "CONFLICT");
          }

          if (
            (input.enabled ?? current.enabled) &&
            input.calculationBasedOn === "base" &&
            !input.shopTaxAddress
          ) {
            throw new CmsError(
              "Enter the store tax address when tax calculation is based on the store location.",
              "CONFLICT",
            );
          }
          const values = [
            [
              STORE_TAX_ENABLED_SETTING_ID,
              STORE_TAX_ENABLED_SETTING_KEY,
              (input.enabled ?? current.enabled) ? "yes" : "no",
            ],
            [
              STORE_TAX_CALCULATION_BASED_ON_SETTING_ID,
              STORE_TAX_CALCULATION_BASED_ON_SETTING_KEY,
              input.calculationBasedOn,
            ],
            [
              STORE_SHOP_TAX_ADDRESS_SETTING_ID,
              STORE_SHOP_TAX_ADDRESS_SETTING_KEY,
              input.shopTaxAddress ? JSON.stringify(input.shopTaxAddress) : "",
            ],
            [
              STORE_PRICES_INCLUDE_TAX_SETTING_ID,
              STORE_PRICES_INCLUDE_TAX_SETTING_KEY,
              input.priceBasis === "inclusive" ? "yes" : "no",
            ],
            [
              STORE_TAX_ROUND_AT_SUBTOTAL_SETTING_ID,
              STORE_TAX_ROUND_AT_SUBTOTAL_SETTING_KEY,
              input.rounding === "subtotal" ? "yes" : "no",
            ],
            [
              STORE_TAX_TOTAL_DISPLAY_SETTING_ID,
              STORE_TAX_TOTAL_DISPLAY_SETTING_KEY,
              input.taxTotalDisplay,
            ],
            [
              STORE_TAX_DISPLAY_SHOP_SETTING_ID,
              STORE_TAX_DISPLAY_SHOP_SETTING_KEY,
              input.taxDisplayShop,
            ],
            [
              STORE_TAX_DISPLAY_CART_SETTING_ID,
              STORE_TAX_DISPLAY_CART_SETTING_KEY,
              input.taxDisplayCart,
            ],
            [
              STORE_PRICE_DISPLAY_SUFFIX_SETTING_ID,
              STORE_PRICE_DISPLAY_SUFFIX_SETTING_KEY,
              input.priceDisplaySuffix,
            ],
          ] as const;

          try {
            for (const [id, key, valueJson] of values) {
              if (
                id === STORE_TAX_ENABLED_SETTING_ID &&
                (input.enabled ?? current.enabled) === current.enabled
              ) {
                continue;
              }
              const existing = await transaction.getDocument(storeSettingsCollection.name, id);
              await commitDocument(
                storeSettingsCollection.name,
                id,
                { key, valueJson, published: false },
                {
                  actor,
                  expectedRevision: revisionOf(existing),
                  expectedPendingVersion: 0,
                  ctx: writeContext,
                },
              );
            }
          } catch (error) {
            if (error instanceof CmsError && error.code === "CONFLICT") {
              throw error;
            }
            throw new CmsError("Store tax settings could not be saved safely.", "CONFLICT");
          }

          return toAdminSettings(await loadStoreTaxSettingsPolicy(transaction));
        });
      },
    }),
  ] as const;
}
