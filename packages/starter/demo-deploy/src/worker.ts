import { DurableObject } from "cloudflare:workers";
interface DemoEnv {
  APP: DurableObjectNamespace<DemoContainer>;
  DATABASE_URL: string;
  DATABASE_URL_UNPOOLED: string;
  TANCOMMERCE_SITE_ORIGIN: string;
  TANCOMMERCE_SHOPPER_SECRET: string;
  TANCOMMERCE_RECOVERY_KEY: string;
  STRIPE_SECRET_KEY: string;
  STRIPE_WEBHOOK_SECRET: string;
  TANCOMMERCE_DEMO_RESET_SECRET: string;
}

export class DemoContainer extends DurableObject<DemoEnv> {
  private starting?: Promise<void>;
  async fetch(request: Request): Promise<Response> {
    this.starting ??= this.start().finally(() => {
      this.starting = undefined;
    });
    await this.starting;
    const url = new URL(request.url);
    const forwarded = new Request(`http://container:8080${url.pathname}${url.search}`, request);
    forwarded.headers.set("x-forwarded-host", url.host);
    forwarded.headers.set("x-forwarded-proto", url.protocol.slice(0, -1));
    if (!this.ctx.container) {
      throw new Error("Container binding is unavailable");
    }
    return this.ctx.container.getTcpPort(8080).fetch(forwarded);
  }
  private async start(): Promise<void> {
    const container = this.ctx.container;
    if (!container) {
      throw new Error("Container binding is unavailable");
    }
    if (!container.running) {
      container.start({
        image: container.images.base,
        instance: "basic",
        enableInternet: true,
        env: {
          DATABASE_URL: this.env.DATABASE_URL,
          DATABASE_URL_UNPOOLED: this.env.DATABASE_URL_UNPOOLED,
          TANCOMMERCE_SITE_ORIGIN: this.env.TANCOMMERCE_SITE_ORIGIN,
          TANCOMMERCE_SHOPPER_SECRET: this.env.TANCOMMERCE_SHOPPER_SECRET,
          TANCOMMERCE_RECOVERY_KEY: this.env.TANCOMMERCE_RECOVERY_KEY,
          STRIPE_SECRET_KEY: this.env.STRIPE_SECRET_KEY,
          STRIPE_WEBHOOK_SECRET: this.env.STRIPE_WEBHOOK_SECRET,
          TANCOMMERCE_DEMO_RESET_SECRET: this.env.TANCOMMERCE_DEMO_RESET_SECRET,
        },
      });
    }
    await container.setInactivityTimeout(120_000);
    const port = container.getTcpPort(8080);
    for (let i = 0; i < 100; i++) {
      try {
        const response = await port.fetch("http://container:8080/", {
          signal: AbortSignal.timeout(10_000),
        });
        await response.body?.cancel();
        if (response.ok) {
          return;
        }
      } catch {
        // The server may still be starting.
      }
      await scheduler.wait(300);
    }
    throw new Error("Demo container did not become ready");
  }
}
export default {
  fetch(request: Request, env: DemoEnv): Promise<Response> {
    if (new URL(request.url).pathname === "/internal/demo/reset") {
      return Promise.resolve(new Response(null, { status: 404 }));
    }
    return env.APP.getByName("store").fetch(request);
  },
  async scheduled(_controller: ScheduledController, env: DemoEnv): Promise<void> {
    const response = await env.APP.getByName("store").fetch(
      new Request("http://container/internal/demo/reset", {
        method: "POST",
        headers: { authorization: `Bearer ${env.TANCOMMERCE_DEMO_RESET_SECRET}` },
      }),
    );
    if (!response.ok) {
      throw new Error(`Demo inventory reset failed with status ${response.status}`);
    }
  },
};
