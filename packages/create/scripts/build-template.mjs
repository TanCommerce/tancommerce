import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../../..");
const starter = join(root, "packages/starter");
const templateRoot =
  process.env.TANCOMMERCE_TEMPLATE_OUTPUT_ROOT ?? resolve(import.meta.dirname, "..");
const output = join(templateRoot, "template");
const checkoutOutput = join(templateRoot, "template-checkout");
function stripWorkspaceBundleImport(directory) {
  const editor = join(directory, "src/product-bundle-components-input.tsx");
  const source = readFileSync(editor, "utf8");
  const standalone = source
    .replace('import { WooBundleImport } from "./woo-bundle-import.tsx";\n', "")
    .replace("      <WooBundleImport disabled={disabled} replace={onChange} />\n", "");
  if (standalone.includes("WooBundleImport")) {
    throw new Error("Could not remove the workspace-only Woo bundle converter.");
  }
  writeFileSync(editor, standalone);
}
const manifest = JSON.parse(readFileSync(join(starter, "package.json"), "utf8"));
const { engines, packageManager } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const { dev, start, test, "seed:demo": seedDemo } = manifest.scripts;

function projectConfig(key) {
  return JSON.parse(
    execFileSync("pnpm", ["config", "get", key, "--location", "project", "--json"], {
      cwd: root,
      encoding: "utf8",
    }),
  );
}

const catalog = projectConfig("catalog");
const overrides = projectConfig("overrides");
const releaseAgeExclusions = projectConfig("minimumReleaseAgeExclude");
const workspace = [
  "# Managed dependency versions for the TanCommerce starter.",
  "catalog:",
  ...Object.entries(catalog).map(
    ([name, version]) => `  ${JSON.stringify(name)}: ${JSON.stringify(version)}`,
  ),
  "",
  "overrides:",
  ...Object.entries(overrides).map(
    ([name, version]) => `  ${JSON.stringify(name)}: ${JSON.stringify(version)}`,
  ),
  "",
  "minimumReleaseAgeExclude:",
  ...releaseAgeExclusions.map((entry) => `  - ${JSON.stringify(entry)}`),
  "",
].join("\n");

rmSync(output, { recursive: true, force: true });
mkdirSync(output);
for (const name of [
  "src",
  "public",
  "scripts",
  "tests",
  "components.json",
  "tsconfig.json",
  "vite.config.ts",
]) {
  cpSync(join(starter, name), join(output, name), {
    recursive: true,
    filter: (source) => {
      const file = basename(source);
      if (name === "tests") {
        return file === "tests" || file === "index.test.ts";
      }
      return (
        !file.startsWith("checkout") &&
        file !== "cms.renderers.tsx" &&
        !(
          name === "src" &&
          [
            "api.downloads.$grantId.ts",
            "newsletter.tsx",
            "newsletter.server.ts",
            "newsletter-link.tsx",
            "api.private-download-files.ts",
            "private-download-files-input.tsx",
            "product-add-on-fields-input.tsx",
            "product-add-on-structured-fields.tsx",
            "woo-bundle-import.tsx",
            "private-download.server.ts",
            "recovered-download.server.ts",
            "private-download-upload.server.ts",
            "shopper-delivery.tsx",
          ].includes(file)
        ) &&
        ![
          "routeTree.gen.ts",
          "start.ts",
          "store-visibility-paths.ts",
          "store-visibility.server.ts",
          "admin.store-visibility.tsx",
          "admin.currency-presentation.tsx",
          "admin.dimension-unit.tsx",
          "admin.cart-navigation.tsx",
          "admin.mail-identity.tsx",
          "admin.placeholder-image.tsx",
          "admin.weight-unit.tsx",
          "admin.guest-checkout.tsx",
          "admin.checkout-privacy.tsx",
          "storefront-agent.test.ts",
          "money-client.test.ts",
          ".DS_Store",
          "shopper-session.ts",
          "staff-checkout.definition.ts",
          "staff-customers.server.ts",
          "staff-customer-search.ts",
          "admin.customers.tsx",
          "demo-inventory.ts",
          "internal.demo.reset.ts",
          "api.stripe.webhook.ts",
          "api.stripe.billing.ts",
          "newsletter.tsx",
          "account.subscription.tsx",
          "stripe-billing.server.ts",
          "admin.recurring-revenue.tsx",
          "admin.stripe-subscriptions.tsx",
          "provider-subscriptions.server.ts",
          "api.shipping.webhook.$carrier.ts",
          "shipment-webhooks.server.ts",
          "cart.recover.tsx",
          "cart.recover.redeem.ts",
          "cart-reminder-consent.tsx",
          "send-cart-reminders.ts",
          "admin.checkout-recovery.tsx",
        ].includes(file)
      );
    },
  });
}
// The published 0.x core includes the browser-safe money entry used by the catalog routes.
const catalogRoute = join(output, "src/routes/index.tsx");
cpSync(join(import.meta.dirname, "catalog-route.txt"), catalogRoute);
cpSync(join(import.meta.dirname, "catalog-seed.txt"), join(output, "scripts/seed-demo.ts"));
cpSync(join(import.meta.dirname, "catalog-test.txt"), join(output, "tests/index.test.ts"));
const productRoute = join(output, "src/routes/products.$productId.tsx");
cpSync(join(import.meta.dirname, "catalog-product-route.txt"), productRoute);
writeFileSync(
  join(output, "src/cart-drawer.tsx"),
  "export function CartDrawer(_props: { products: unknown }) { return null; }\n",
);
// The published catalog uses the stable core and has no currency-presentation operations yet.
writeFileSync(
  join(output, "src/currency-presentation.tsx"),
  'import { formatMoney } from "tancommerce/money";\n' +
    'import type { Money } from "tancommerce/money";\n' +
    'import { createContext } from "react";\n' +
    "export const CurrencyPresentationContext = createContext<null>(null);\n" +
    "export function PresentedMoney({ value }: { value: Money }) { return <>{formatMoney(value)}</>; }\n",
);
const shell = join(output, "src/store-shell.tsx");
const shellSource = readFileSync(shell, "utf8");
const catalogShell = shellSource
  .replace('import { NewsletterLink } from "./newsletter-link.tsx";\n', "")
  .replace("            <NewsletterLink />\n", "")
  .replace('import { currencyPresentationSchema } from "tancommerce/money";\n', "")
  .replace('import type { CurrencyPresentation } from "tancommerce/money";\n', "")
  .replace(
    / {2}const \[currencyPresentation, setCurrencyPresentation\] = useState<CurrencyPresentation \| null>\(\n {4}null,\n {2}\);\n/,
    "",
  )
  .replace(
    / {4}const currencyUrl = new URL\([\s\S]*?\n {6}\}\);\n(?= {4}return \(\) => controller.abort\(\);)/,
    "",
  )
  .replace("value={currencyPresentation}", "value={null}");
if (
  catalogShell.includes("currencyPresentationSchema") ||
  catalogShell.includes("setCurrencyPresentation") ||
  catalogShell.includes("value={currencyPresentation}")
) {
  throw new Error("The published catalog must not require currency-presentation operations.");
}
writeFileSync(
  shell,
  catalogShell
    .replace('<a href="/checkout">Cart</a>', '<a href="/#shop">Shop</a>')
    .replaceAll(/\s*<a href="\/checkout\/recovery">Find an order<\/a>/g, "")
    .replaceAll(/\s*<a href="\/checkout">Checkout<\/a>/g, ""),
);
writeFileSync(
  join(output, "src/cms.definition.ts"),
  'export { definition, theme } from "./cms.catalog.ts";\n',
);
const catalogViteConfig = join(output, "vite.config.ts");
const catalogViteConfigSource = readFileSync(catalogViteConfig, "utf8");
const catalogViteConfigWithoutCustomRenderer = catalogViteConfigSource.replace(
  '                renderers: "../cms.renderers.tsx",\n',
  "",
);
if (catalogViteConfigWithoutCustomRenderer === catalogViteConfigSource) {
  throw new Error("The catalog starter must not require checkout-only CMS renderers.");
}
writeFileSync(catalogViteConfig, catalogViteConfigWithoutCustomRenderer);
writeFileSync(
  join(output, "src/checkout-routes.ts"),
  'import { route } from "@tanstack/virtual-file-routes";\nexport const checkoutRoutes = [route("/products/$productId", "./products.$productId.tsx")];\n',
);
writeFileSync(
  join(output, "src/routes/cart-actions.tsx"),
  'export function CartAction(_props: { variantId: string }) { return null; }\nexport function CartLink(_props: { children: import("react").ReactNode }) { return null; }\n',
);
writeFileSync(
  join(output, "src/cms.server.ts"),
  `import { createMockAuthConfig, defineCms } from "@tanstack/cms-core";
import { createPgliteStorage } from "@tanstack/cms-store-postgres/pglite";
import { tancommerce } from "tancommerce";
import { definition, theme } from "./cms.definition.ts";

const dev = import.meta.env?.DEV ?? false;
export const cms = defineCms(definition, {
  blockTypes: [],
  plugins: [tancommerce()],
  storage: createPgliteStorage,
  dataDir: ".data",
  theme,
  dev,
  auth: dev ? createMockAuthConfig() : undefined,
});
`,
);
stripWorkspaceBundleImport(output);
// The catalog-only template has no private extension dependencies.
writeFileSync(
  join(output, "src/bundle-storefront.server.ts"),
  'import type { StorefrontBundle } from "./bundle-storefront.ts";\n' +
    "export function storefrontBundlesEnabled() { return false; }\n" +
    "export async function loadStorefrontBundle(_id: string): Promise<StorefrontBundle | null> { return null; }\n",
);
cpSync(join(root, "LICENSE"), join(output, "LICENSE"));
cpSync(join(starter, ".gitignore"), join(output, "gitignore"));
cpSync(join(import.meta.dirname, "prepare-cms.mjs"), join(output, "scripts/prepare-cms.mjs"));
cpSync(join(import.meta.dirname, "seed-if-fresh.mjs"), join(output, "scripts/seed-if-fresh.mjs"));
cpSync(join(import.meta.dirname, "starter-readme.md"), join(output, "README.md"));

// Standalone installs use the stable 0.x release, including its CMS source pin.
const standalone = {
  name: "tancommerce-store",
  private: true,
  type: "module",
  engines,
  packageManager,
  scripts: {
    "seed:demo": seedDemo,
    dev: `vpx scripts/seed-if-fresh.mjs && ${dev}`,
    "dev:empty": dev,
    build: "vp build && node .tanstack-cms/copy-pglite-assets.mjs",
    start,
    test,
  },
  dependencies: {
    ...Object.fromEntries(
      Object.entries(manifest.dependencies).filter(
        ([name]) =>
          !["@tancommerce/product-add-ons", "@tancommerce/product-bundles"].includes(name),
      ),
    ),
    tancommerce: "0.1.0",
  },
  devDependencies: Object.fromEntries(
    Object.entries(manifest.devDependencies).filter(
      ([name]) => !["@cloudflare/vite-plugin", "@cloudflare/workers-types", "cf"].includes(name),
    ),
  ),
};
writeFileSync(join(output, "package.json"), `${JSON.stringify(standalone, null, 2)}\n`);
writeFileSync(join(output, "pnpm-workspace.yaml"), workspace);

// The checkout starter targets the stable core release that includes offline-payment operations.
rmSync(checkoutOutput, { recursive: true, force: true });
mkdirSync(checkoutOutput);
for (const name of [
  "src",
  "public",
  "scripts",
  "tests",
  "components.json",
  "tsconfig.json",
  "vite.config.ts",
  ".env.example",
]) {
  cpSync(join(starter, name), join(checkoutOutput, name), {
    recursive: true,
    filter: (source) =>
      ![
        "routeTree.gen.ts",
        ".DS_Store",
        "product-add-ons.test.tsx",
        "product-add-on-fields-input.test.tsx",
        "product-add-on-fields-input.tsx",
        "product-add-on-structured-fields.tsx",
        "woo-bundle-import.tsx",
      ].includes(basename(source)),
  });
}
stripWorkspaceBundleImport(checkoutOutput);
// The extension is optional and is not part of the standalone registry profile.
const checkoutCms = join(checkoutOutput, "src/cms.server.ts");
const checkoutRenderers = join(checkoutOutput, "src/cms.renderers.tsx");
const checkoutRenderersSource = readFileSync(checkoutRenderers, "utf8")
  .replace('import { ProductAddOnFieldsInput } from "./product-add-on-fields-input.tsx";\n', "")
  .replace("    productAddOnFields: ProductAddOnFieldsInput,\n", "");
if (checkoutRenderersSource.includes("ProductAddOnFieldsInput")) {
  throw new Error("Could not remove the workspace-only add-on field renderer.");
}
writeFileSync(checkoutRenderers, checkoutRenderersSource);
const checkoutCmsSource = readFileSync(checkoutCms, "utf8")
  .replace(
    'import {\n  describeProductBundleOrderLine,\n  productBundlesCms,\n  productBundlesCheckout,\n} from "@tancommerce/product-bundles";\n',
    "",
  )
  .replace(
    'import {\n  describeProductAddOnOrderLine,\n  productAddOnsCms,\n  productAddOnsPricing,\n} from "@tancommerce/product-add-ons";\n',
    "",
  )
  .replace(
    / {2}\.\.\.\(process\.env\.TANCOMMERCE_PRODUCT_ADD_ONS === "true"[\s\S]*? {2}saveForLater:/,
    "  saveForLater:",
  )
  .replace(
    "    // Historical orders remain readable when new extension sales are disabled.\n    describeOrderLine: (configuration) => [\n      ...describeProductAddOnOrderLine(configuration),\n      ...describeProductBundleOrderLine(configuration),\n    ],\n",
    "",
  );
if (
  checkoutCmsSource.includes("@tancommerce/product-add-ons") ||
  checkoutCmsSource.includes("@tancommerce/product-bundles") ||
  checkoutCmsSource.includes("productAddOnsPricing") ||
  checkoutCmsSource.includes("describeProductAddOnOrderLine") ||
  checkoutCmsSource.includes("describeProductBundleOrderLine")
) {
  throw new Error(
    "Could not remove the workspace-only extension registrations from the checkout template.",
  );
}
writeFileSync(checkoutCms, checkoutCmsSource);
const checkoutServer = join(checkoutOutput, "src/checkout-server.ts");
writeFileSync(
  checkoutServer,
  readFileSync(checkoutServer, "utf8")
    .split("\n")
    .filter(
      (line) =>
        !line.includes('cartBundles?: TanCommerceOptions["cartBundles"]') &&
        !line.includes("cartBundles: options.cartBundles,"),
    )
    .join("\n")
    .replace(
      / {2}const hasBundlesPlugin = commercePlugins\.some\([\s\S]*? {2}configureProductAddOns\(/,
      "  configureProductAddOns(",
    ),
);

// The registry template does not depend on the private workspace bundle package.
writeFileSync(
  join(checkoutOutput, "src/bundle-storefront.server.ts"),
  'import type { StorefrontBundle } from "./bundle-storefront.ts";\n' +
    "export function storefrontBundlesEnabled() { return false; }\n" +
    "export async function loadStorefrontBundle(_id: string): Promise<StorefrontBundle | null> { return null; }\n",
);

cpSync(join(root, "LICENSE"), join(checkoutOutput, "LICENSE"));
cpSync(join(starter, ".gitignore"), join(checkoutOutput, "gitignore"));
cpSync(
  join(import.meta.dirname, "prepare-cms.mjs"),
  join(checkoutOutput, "scripts/prepare-cms.mjs"),
);
cpSync(
  join(import.meta.dirname, "seed-if-fresh.mjs"),
  join(checkoutOutput, "scripts/seed-if-fresh.mjs"),
);
cpSync(join(import.meta.dirname, "checkout-readme.md"), join(checkoutOutput, "README.md"));
writeFileSync(
  join(checkoutOutput, "package.json"),
  `${JSON.stringify({ ...standalone, scripts: { ...standalone.scripts, "cart:send-reminders": manifest.scripts["cart:send-reminders"] }, dependencies: { ...standalone.dependencies, tancommerce: "0.1.0" } }, null, 2)}\n`,
);
writeFileSync(join(checkoutOutput, "pnpm-workspace.yaml"), workspace);

// The published checkout targets a registry release. Keep workspace-only APIs in the candidate.
const stableCheckout = join(templateRoot, "template-checkout-stable");
rmSync(stableCheckout, { recursive: true, force: true });
cpSync(checkoutOutput, stableCheckout, { recursive: true });
for (const file of [
  "src/start.ts",
  "src/newsletter.server.ts",
  "src/newsletter-link.tsx",
  "src/routes/newsletter.tsx",
  "src/recovered-download.server.ts",
  "src/routes/checkout.recovery.download.$grantId.ts",
  "src/store-visibility-paths.ts",
  "src/store-visibility.server.ts",
  "src/routes/admin.store-visibility.tsx",
  "src/routes/admin.currency-presentation.tsx",
  "src/routes/admin.dimension-unit.tsx",
  "src/routes/admin.cart-navigation.tsx",
  "src/routes/admin.mail-identity.tsx",
  "src/routes/admin.placeholder-image.tsx",
  "src/routes/admin.weight-unit.tsx",
  "src/routes/admin.guest-checkout.tsx",
  "src/routes/admin.checkout-privacy.tsx",
  "src/routes/account.subscription.tsx",
  "src/routes/admin.recurring-revenue.tsx",
  "src/routes/admin.stripe-subscriptions.tsx",
  "src/routes/api.stripe.billing.ts",
  "src/routes/api.shipping.webhook.$carrier.ts",
]) {
  rmSync(join(stableCheckout, file), { force: true });
}
cpSync(
  join(output, "src/currency-presentation.tsx"),
  join(stableCheckout, "src/currency-presentation.tsx"),
);
writeFileSync(join(stableCheckout, "src/store-shell.tsx"), catalogShell);
const stableHome = join(stableCheckout, "src/routes/index.tsx");
writeFileSync(
  stableHome,
  readFileSync(stableHome, "utf8")
    .replace('import { NewsletterLink } from "../newsletter-link.tsx";\n', "")
    .replace("        <NewsletterLink />\n", ""),
);
const stableStaff = join(stableCheckout, "src/staff-checkout.definition.ts");
writeFileSync(
  stableStaff,
  readFileSync(stableStaff, "utf8")
    .split("\n")
    .filter(
      (line) =>
        !line.includes('"/store-visibility"') &&
        !line.includes('"/currency-presentation"') &&
        !line.includes('"/recurring-revenue"') &&
        !line.includes('"/stripe-subscriptions"') &&
        !line.includes('"/weight-unit"') &&
        !line.includes('"/dimension-unit"') &&
        !line.includes('"/guest-checkout"') &&
        !line.includes('"/checkout-privacy"') &&
        !line.includes('"/cart-navigation"') &&
        !line.includes('"/mail-identity"') &&
        !line.includes('"/placeholder-image"'),
    )
    .join("\n"),
);
const stableRoutes = join(stableCheckout, "src/checkout-routes.ts");
writeFileSync(
  stableRoutes,
  readFileSync(stableRoutes, "utf8")
    .split("\n")
    .filter(
      (line) =>
        ![
          "newsletter.tsx",
          "checkout.recovery.download.$grantId.ts",
          "account.subscription.tsx",
          "api.stripe.billing.ts",
          "api.shipping.webhook.$carrier.ts",
        ].some((file) => line.includes(file)),
    )
    .join("\n"),
);
const stableSetup = join(stableCheckout, "src/routes/admin.store-setup.tsx");
const stableSetupSource = readFileSync(stableSetup, "utf8");
writeFileSync(
  stableSetup,
  stableSetupSource.replaceAll(/ {10}<Button[\s\S]*?<\/Button>\n/g, (button) =>
    [
      "/admin/currency-presentation",
      "/admin/dimension-unit",
      "/admin/guest-checkout",
      "/admin/checkout-privacy",
      "/admin/cart-navigation",
      "/admin/placeholder-image",
      "/admin/weight-unit",
    ].some((path) => button.includes(path))
      ? ""
      : button,
  ),
);
// The pinned core does not expose the checkout privacy notice operation.
const stableCheckoutRoute = join(stableCheckout, "src/routes/checkout.tsx");
const stableCheckoutSource = readFileSync(stableCheckoutRoute, "utf8");
const privacyNoticeBlock =
  / {2}const privacyResponse = await cmsCheckoutRequest\([\s\S]*?(?= {2}const selectionResponse = await cmsCheckoutRequest\()/;
if (!privacyNoticeBlock.test(stableCheckoutSource)) {
  throw new Error("Checkout privacy notice block was not found in the stable template.");
}
writeFileSync(
  stableCheckoutRoute,
  stableCheckoutSource.replace(privacyNoticeBlock, '  const privacyNotice = "";\n'),
);
const stableOrders = join(stableCheckout, "src/routes/admin.orders.tsx");
writeFileSync(
  stableOrders,
  readFileSync(stableOrders, "utf8").replace(
    "const supportsOrderListFilters = true;",
    "const supportsOrderListFilters = false;",
  ),
);
const stableCheckoutServer = join(stableCheckout, "src/checkout-server.ts");
const stableCheckoutServerSource = readFileSync(stableCheckoutServer, "utf8")
  .split("\n")
  .filter(
    (line) =>
      !line.includes("newsletter.server.ts") &&
      !line.includes("newsletter?: StorefrontNewsletterOptions") &&
      !line.includes("configureNewsletter(origin, options.newsletter)") &&
      !line.includes("stripeCheckoutTax") &&
      !line.includes('cartBundles?: TanCommerceOptions["cartBundles"]') &&
      !line.includes("cartBundles: options.cartBundles,") &&
      !line.includes('itemPricingExtensions?: TanCommerceOptions["itemPricingExtensions"]') &&
      !line.includes("itemPricingExtensions: options.itemPricingExtensions,"),
  )
  .join("\n")
  .replace(
    / {2}const hasBundlesPlugin = commercePlugins\.some\([\s\S]*? {2}configureProductAddOns\(/,
    "  configureProductAddOns(",
  )
  .replace(
    'options.itemPricingExtensions?.some((extension) => extension.id === "product-add-ons") === true',
    "false",
  )
  .replace(
    'import { setMailAdapter, withStoreMailIdentity } from "tancommerce";',
    'import { setMailAdapter } from "tancommerce";',
  )
  .replace(
    "setMailAdapter(withStoreMailIdentity(options.mailAdapter));",
    "setMailAdapter(options.mailAdapter);",
  );
writeFileSync(stableCheckoutServer, stableCheckoutServerSource);
// The pinned core supports manual destination entry.
writeFileSync(
  join(stableCheckout, "src/checkout-delivery-areas.server.ts"),
  "export async function loadDeliveryAreas(_destination: object): Promise<Array<string>> { return []; }\n",
);
// These optional provider adapters are unavailable in the pinned registry core.
writeFileSync(
  join(stableCheckout, "src/stripe-billing.server.ts"),
  `export type StorefrontStripeBillingOptions = Record<string, unknown>;
export function configureStripeBilling(options?: StorefrontStripeBillingOptions) {
  if (options) throw new Error("Stripe billing requires a newer TanCommerce core.");
}
export async function subscriptionPage() { return { kind: "unavailable" as const }; }
export function submitSubscription() { return new Response(null, { status: 503 }); }
export function stripeBillingWebhook() { return new Response(null, { status: 503 }); }
export async function stripeRecurringRevenue() { return { kind: "unconfigured" as const }; }
`,
);
writeFileSync(
  join(stableCheckout, "src/shipment-webhooks.server.ts"),
  `export function configureShipmentWebhooks(shipping: unknown, secrets: unknown) {
  if (shipping || secrets) throw new Error("Shipment webhooks require a newer TanCommerce core.");
}
export function handleStarterShipmentWebhook(_request: Request, carrier: string) {
  return new Response(null, { status: carrier === "chowdeck-relay" || carrier === "fez-delivery" ? 503 : 404 });
}
`,
);
const stableManifest = join(stableCheckout, "package.json");
const stablePackage = JSON.parse(readFileSync(stableManifest, "utf8"));
stablePackage.dependencies.tancommerce = "0.4.0";
writeFileSync(stableManifest, `${JSON.stringify(stablePackage, null, 2)}\n`);

const stableReadme = join(stableCheckout, "README.md");
writeFileSync(
  stableReadme,
  readFileSync(stableReadme, "utf8") +
    "\n### Registry checkout profile\n\nThis profile pins tancommerce 0.4.0. Store visibility, currency presentation, weight and dimension settings, placeholder images, guest checkout policy, Stripe billing and shipment webhooks require a newer core and are available in the workspace candidate profile.\n",
);
