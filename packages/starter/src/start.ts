import { createMiddleware, createStart } from "@tanstack/react-start";
import { isProviderCallback } from "./store-visibility-paths.ts";

const storeVisibility = createMiddleware().server(async ({ request, next }) => {
  if (isProviderCallback(request)) {
    return next();
  }
  let decision;
  try {
    const { starterVisibility } = await import("./store-visibility.server.ts");
    decision = await starterVisibility(request);
  } catch {
    return new Response("Store visibility is unavailable.", {
      status: 503,
      headers: { "cache-control": "private, no-store" },
    });
  }
  if (!decision.allowed) {
    return new Response(decision.status === 503 ? "Store coming soon." : "Store is private.", {
      status: decision.status,
      headers: { "cache-control": decision.cacheControl },
    });
  }
  const result = await next();
  if (decision.cacheControl) {
    const response = result.response;
    const headers = new Headers(response.headers);
    headers.set("cache-control", decision.cacheControl);
    headers.append("vary", "Cookie, Authorization");
    return {
      ...result,
      response: new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      }),
    };
  }
  return result;
});

export const startInstance = createStart(() => ({ requestMiddleware: [storeVisibility] }));
