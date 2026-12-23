import { Button } from "./components/ui/button";
import { Card } from "./components/ui/card";
import { Lightbox } from "./lightbox";

export function Site() {
  return (
    <>
      <a className="skip" href="#main">
        {"Skip to content"}
      </a>
      <header className="header">
        <div className="wrap nav">
          <a className="brand" href="#top">
            <img className="mark" src="/brand-mark.svg" width="38" height="38" alt="" />
            {" TanCommerce"}
          </a>
          <nav aria-label="Primary">
            <a href="#documentation">{"Documentation"}</a>
            <a href="#starter">{"Starter"}</a>
            <a href="#contribute">{"Contribute"}</a>
          </nav>
        </div>
      </header>
      <main id="main">
        <section className="hero wrap" id="top">
          <div>
            <span className="eyebrow">{"A TANSTACK CMS COMMERCE PLUGIN"}</span>
            <h1>
              {"Commerce, built for "}
              <em>{"TanStack CMS."}</em>
            </h1>
            <p className="lede">
              {
                "\n            Build on the CMS you know. TanCommerce brings a product catalog and a growing set of\n            commerce primitives to your application.\n          "
              }
            </p>
            <div className="actions">
              <Button
                size="lg"
                className="h-11 px-5 text-primary-foreground no-underline shadow-sm"
                render={<a href="#documentation" />}
              >
                {"Read the documentation"}
                <span aria-hidden="true">{"→"}</span>
              </Button>
              <a className="text-link" href="#starter">
                {"Explore the starter "}
                <span aria-hidden="true">{"↗"}</span>
              </a>
            </div>
            <p className="status">
              <span></span>
              {" 0.x release · Catalog and Stripe checkout example available"}
            </p>
          </div>
          <figure className="hero-image">
            <div className="window">
              <span></span>
              <span></span>
              <span></span>
              <small>{"Starter / catalog"}</small>
            </div>
            <img
              src="screenshots/catalog.png"
              width="1440"
              height="1000"
              fetchPriority="high"
              alt="TanCommerce starter catalog with demo products and availability"
            />
          </figure>
        </section>
        <section className="wrap quick" aria-label="Documentation sections">
          <Card className="quick-card">
            <a href="#getting-started">
              <b>{"01"}</b>
              <div>
                <strong>{"Getting started"}</strong>
                <p>{"Install the stable 0.x release."}</p>
              </div>
              <span>{"↗"}</span>
            </a>
          </Card>
          <Card className="quick-card">
            <a href="#catalog">
              <b>{"02"}</b>
              <div>
                <strong>{"Catalog"}</strong>
                <p>{"Read products and variants."}</p>
              </div>
              <span>{"↗"}</span>
            </a>
          </Card>
          <Card className="quick-card">
            <a href="#checkout">
              <b>{"03"}</b>
              <div>
                <strong>{"Checkout"}</strong>
                <p>{"Run the single-merchant example."}</p>
              </div>
              <span>{"↗"}</span>
            </a>
          </Card>
        </section>
        <section className="section wrap" id="starter">
          <div className="section-heading">
            <div>
              <span className="eyebrow">{"THE REFERENCE APP"}</span>
              <h2>{"See the starter in action."}</h2>
            </div>
            <p>
              {
                "\n            These screenshots show the local reference app with demo data. Payment uses Stripe test\n            mode; guest recovery uses captured test mail. No live payment or email was sent. Select\n            an image to explore the screenshots.\n          "
              }
            </p>
          </div>
          <h3 className="gallery-heading">{"Shopping and payment"}</h3>
          <div className="gallery">
            <figure>
              <a href="screenshots/catalog.png" aria-label="Open full-size screenshot: Storefront">
                <img
                  loading="lazy"
                  src="screenshots/catalog.png"
                  width="1440"
                  height="1000"
                  alt="Ceramic Studio storefront and featured collection"
                />
              </a>
              <figcaption>
                <b>{"Storefront"}</b>
              </figcaption>
            </figure>
            <figure>
              <a
                href="screenshots/catalog-products.png"
                aria-label="Open full-size screenshot: Catalog"
              >
                <img
                  loading="lazy"
                  src="screenshots/catalog-products.png"
                  width="1440"
                  height="1000"
                  alt="Published products, prices and availability"
                />
              </a>
              <figcaption>
                <b>{"Catalog"}</b>
              </figcaption>
            </figure>
            <figure>
              <a
                href="screenshots/product.png"
                aria-label="Open full-size screenshot: Product detail"
              >
                <img
                  loading="lazy"
                  src="screenshots/product.png"
                  width="1440"
                  height="1000"
                  alt="Product image, variants and quantity"
                />
              </a>
              <figcaption>
                <b>{"Product detail"}</b>
              </figcaption>
            </figure>
            <figure>
              <a href="screenshots/cart.png" aria-label="Open full-size screenshot: Cart">
                <img
                  loading="lazy"
                  src="screenshots/cart.png"
                  width="1440"
                  height="1000"
                  alt="Cart drawer with a demo product"
                />
              </a>
              <figcaption>
                <b>{"Cart"}</b>
              </figcaption>
            </figure>
            <figure>
              <a
                href="screenshots/checkout-empty.png"
                aria-label="Open full-size screenshot: Empty checkout"
              >
                <img
                  loading="lazy"
                  src="screenshots/checkout-empty.png"
                  width="1440"
                  height="1000"
                  alt="Checkout before a cart is available"
                />
              </a>
              <figcaption>
                <b>{"Empty checkout"}</b>
              </figcaption>
            </figure>
            <figure>
              <a
                href="screenshots/checkout.png"
                aria-label="Open full-size screenshot: Checkout review"
              >
                <img
                  loading="lazy"
                  src="screenshots/checkout.png"
                  width="1440"
                  height="1000"
                  alt="Order summary, product image, total and email"
                />
              </a>
              <figcaption>
                <b>{"Checkout review"}</b>
              </figcaption>
            </figure>
            <figure>
              <a
                href="screenshots/stripe-checkout.png"
                aria-label="Open full-size screenshot: Stripe checkout"
              >
                <img
                  className="gallery-portrait"
                  loading="lazy"
                  src="screenshots/stripe-checkout.png"
                  width="380"
                  height="938"
                  alt="Stripe-hosted payment form in test mode"
                />
              </a>
              <figcaption>
                <b>{"Stripe checkout"}</b>
              </figcaption>
            </figure>
            <figure>
              <a
                href="screenshots/order-confirmation.png"
                aria-label="Open full-size screenshot: Order status"
              >
                <img
                  loading="lazy"
                  src="screenshots/order-confirmation.png"
                  width="1440"
                  height="1000"
                  alt="Successful test payment and order status"
                />
              </a>
              <figcaption>
                <b>{"Order status"}</b>
              </figcaption>
            </figure>
          </div>
          <h3 className="gallery-heading">{"Order recovery"}</h3>
          <div className="gallery">
            <figure>
              <a
                href="screenshots/recovery.png"
                aria-label="Open full-size screenshot: Recovery request"
              >
                <img
                  loading="lazy"
                  src="screenshots/recovery.png"
                  width="1440"
                  height="1000"
                  alt="Request a guest order recovery link"
                />
              </a>
              <figcaption>
                <b>{"Recovery request"}</b>
              </figcaption>
            </figure>
            <figure>
              <a
                href="screenshots/recovery-link.png"
                aria-label="Open full-size screenshot: Recovery link"
              >
                <img
                  loading="lazy"
                  src="screenshots/recovery-link.png"
                  width="1440"
                  height="1000"
                  alt="Confirm opening a guest recovery link"
                />
              </a>
              <figcaption>
                <b>{"Recovery link"}</b>
              </figcaption>
            </figure>
            <figure>
              <a
                href="screenshots/recovered-order.png"
                aria-label="Open full-size screenshot: Recovered order"
              >
                <img
                  loading="lazy"
                  src="screenshots/recovered-order.png"
                  width="1440"
                  height="1000"
                  alt="Paid demo order after recovery"
                />
              </a>
              <figcaption>
                <b>{"Recovered order"}</b>
              </figcaption>
            </figure>
            <figure>
              <a
                href="screenshots/recovered-empty.png"
                aria-label="Open full-size screenshot: No recovered order"
              >
                <img
                  loading="lazy"
                  src="screenshots/recovered-empty.png"
                  width="1440"
                  height="1000"
                  alt="Recovery without a valid order grant"
                />
              </a>
              <figcaption>
                <b>{"No recovered order"}</b>
              </figcaption>
            </figure>
          </div>
          <h3 className="gallery-heading">{"Merchant screens"}</h3>
          <div className="gallery">
            <figure>
              <a
                href="screenshots/admin-catalog.png"
                aria-label="Open full-size screenshot: CMS collections"
              >
                <img
                  loading="lazy"
                  src="screenshots/admin-catalog.png"
                  width="1440"
                  height="1000"
                  alt="Products, variants and a demo order in CMS admin"
                />
              </a>
              <figcaption>
                <b>{"CMS collections"}</b>
              </figcaption>
            </figure>
            <figure>
              <a
                href="screenshots/admin-variant.png"
                aria-label="Open full-size screenshot: Variant editor"
              >
                <img
                  loading="lazy"
                  src="screenshots/admin-variant.png"
                  width="1440"
                  height="1000"
                  alt="Edit a product variant, price and inventory"
                />
              </a>
              <figcaption>
                <b>{"Variant editor"}</b>
              </figcaption>
            </figure>
            <figure>
              <a
                href="screenshots/admin-recovery.png"
                aria-label="Open full-size screenshot: Staff recovery"
              >
                <img
                  loading="lazy"
                  src="screenshots/admin-recovery.png"
                  width="1440"
                  height="1000"
                  alt="Checkout recovery screen with no recovery targets"
                />
              </a>
              <figcaption>
                <b>{"Staff recovery"}</b>
              </figcaption>
            </figure>
          </div>
        </section>
        <section className="docs" id="documentation">
          <div className="wrap docs-grid">
            <aside>
              <span className="eyebrow">{"DOCUMENTATION"}</span>
              <h2>{"Start building."}</h2>
              <p>{"Guides for installing the catalog and running a checkout example."}</p>
              <nav aria-label="Documentation">
                <a href="#getting-started">{"Getting started"}</a>
                <a href="#catalog">{"Read the catalog"}</a>
                <a href="#checkout">{"Checkout example"}</a>
                <a href="#run-starter">{"Run the starter"}</a>
              </nav>
            </aside>
            <div className="articles">
              <article id="getting-started">
                <span className="number">{"01 / GETTING STARTED"}</span>
                <h3>{"Install the stable 0.x release"}</h3>
                <p>
                  {"\n                Use the npm "}
                  <code>{"latest"}</code>
                  {
                    " dist-tag for the stable 0.x release. The separate alpha tag is for prereleases and is not used here. The package preparation script builds its pinned TanStack CMS revision locally. You need Node.js 22.18 or newer, Git, npm and pnpm.\n              "
                  }
                </p>
                <pre>
                  <code>
                    {
                      'build_dir=$(mktemp -d)\n(cd "$build_dir" && npm pack tancommerce@latest)\ntar -xzf "$build_dir"/tancommerce-*.tgz -C "$build_dir"\nnode "$build_dir/package/scripts/prepare-cms.mjs"\npnpm add @tanstack/cms-core@file:.tanstack-cms/core "$build_dir"/tancommerce-*.tgz'
                    }
                  </code>
                </pre>
                <p>
                  {
                    "\n                Installing the same archive used for preparation keeps the core package and CMS revision aligned. Use the local CMS build for other @tanstack/cms-* dependencies and pnpm overrides so the app shares one runtime.\n              "
                  }
                </p>
                <p>
                  <a href="https://github.com/TanCommerce/tancommerce/blob/main/docs/core-usage-reference.md">
                    {"Using an existing app? Read the full core integration guide."}
                  </a>
                </p>
                <h4>{"Register the plugin"}</h4>
                <pre>
                  <code>
                    {
                      '// cms.definition.ts\nimport { defineCmsDefinition } from "@tanstack/cms-core/definition";\nimport { tancommerceDefinition } from "tancommerce/definition";\n\nexport const definition = defineCmsDefinition({\n  collections: [],\n  plugins: [tancommerceDefinition],\n});'
                    }
                  </code>
                </pre>
                <pre>
                  <code>
                    {
                      '// cms.config.ts\nimport { defineCms } from "@tanstack/cms-core";\nimport { tancommerce } from "tancommerce";\nimport { definition } from "./cms.definition";\n\nexport const cms = defineCms(definition, {\n  blockTypes: [],\n  plugins: [tancommerce()],\n});'
                    }
                  </code>
                </pre>
                <p>
                  {
                    "\n                In an existing app, append the plugin to your existing definition and runtime\n                configuration and retain your host's storage and staff authentication.\n              "
                  }
                </p>
              </article>
              <article id="catalog">
                <span className="number">{"02 / CATALOG"}</span>
                <h3>{"Read your catalog"}</h3>
                <p>
                  {
                    "\n                Publish products and variants in the CMS admin, then call\n                "
                  }
                  <code>{"readCatalog()"}</code>
                  {
                    " in a server loader. The result contains published\n                products with published, active variants, including SKU, price in minor units and\n                availability. TanCommerce 0.1.0 supports USD, EUR, GBP, NGN, GHS, KES and ZAR.\n              "
                  }
                </p>
                <pre>
                  <code>
                    {
                      'import { readCatalog } from "tancommerce/catalog";\n\nconst products = await readCatalog();'
                    }
                  </code>
                </pre>
                <p>
                  {
                    "\n                Use these values for display. The server must calculate the price used for any\n                purchase.\n              "
                  }
                </p>
              </article>
              <article id="checkout">
                <span className="number">{"03 / CHECKOUT EXAMPLE"}</span>
                <h3>{"Run a checkout example"}</h3>
                <p>
                  {
                    "\n                The published creator can scaffold a single-merchant, platform-owned Stripe example. The generated project pins its own TanCommerce and TanStack CMS versions; review its package.json and README for the exact setup before relying on any capability.\n              "
                  }
                </p>
                <pre>
                  <code>
                    {
                      "pnpm dlx @tancommerce/create@latest my-store --checkout\ncd my-store\nnode scripts/prepare-cms.mjs\npnpm install\ncp .env.example .env\n# Configure local Stripe test credentials and the webhook endpoint, then run:\npnpm run dev"
                    }
                  </code>
                </pre>
                <p>
                  {
                    "\n                This is a local 0.x integration example. It does not configure marketplace seller onboarding, transfers or payouts. The host supplies shopper identity, staff authentication, storage, route placement, Stripe credentials and webhook configuration. Verify provider behavior in the intended host before production use.\n              "
                  }
                </p>
                <div className="note">
                  <strong>{"Keep secrets server-side."}</strong>
                  {
                    " Never store Stripe secret keys in CMS\n                documents or trust a price submitted by the browser.\n              "
                  }
                </div>
              </article>
              <article id="run-starter">
                <span className="number">{"04 / STARTER"}</span>
                <h3>{"Run the reference app"}</h3>
                <p>
                  {
                    "\n                Clone the public repository, prepare the pinned CMS packages and start the local\n                starter. The optional seed adds a Stoneware Mug and preserves existing records.\n              "
                  }
                </p>
                <pre>
                  <code>
                    {
                      "vp run cms:prepare\nvp install\nvp run --filter tancommerce build\nvp run --filter @tancommerce/starter seed:demo\nvp run --filter @tancommerce/starter dev"
                    }
                  </code>
                </pre>
                <p>
                  {
                    "\n                The local starter uses demo staff authentication and PGlite. Configure real staff\n                authentication and suitable PostgreSQL storage before hosting it. Checkout also\n                needs a configured Stripe test account, webhook and server secrets.\n              "
                  }
                </p>
              </article>
            </div>
          </div>
        </section>
        <section className="contribute wrap" id="contribute">
          <div>
            <span className="eyebrow">{"BUILD WITH US"}</span>
            <h2>
              {"Help shape commerce"}
              <br />
              {"for the TanStack ecosystem."}
            </h2>
            <p>
              {
                "\n            We welcome feedback on integrations, developer experience, accessibility, documentation,\n            and reliable commerce workflows. TanCommerce is an independent project and is not an\n            official TanStack product.\n          "
              }
            </p>
            <p>
              {
                "Explore the public repository, open an issue, or contribute a focused pull request."
              }
            </p>
            <Button
              size="lg"
              className="h-11 px-5 text-primary-foreground no-underline shadow-sm"
              render={<a href="https://github.com/TanCommerce/tancommerce" />}
            >
              {"Visit the repository"}
              <span aria-hidden="true">{"↗"}</span>
            </Button>
          </div>
          <div className="contribute-aside">
            <span>{"MIT LICENSE"}</span>
            <p>
              {"Thoughtful contributions."}
              <br />
              {"Practical commerce."}
              <br />
              {"Built together."}
            </p>
          </div>
        </section>
      </main>
      <footer>
        <div className="wrap">
          <strong>{"TanCommerce"}</strong>
          <span>{"Independent commerce for TanStack CMS."}</span>
          <a href="https://github.com/TanStack/cms">{"Explore TanStack CMS ↗"}</a>
        </div>
      </footer>
      <Lightbox />
    </>
  );
}
