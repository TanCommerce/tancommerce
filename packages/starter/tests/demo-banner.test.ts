import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { DemoBanner } from "../src/demo-banner.tsx";

afterEach(() => vi.unstubAllEnvs());

it("shows visitor guidance only when the public demo is enabled", () => {
  vi.stubEnv("VITE_TANCOMMERCE_DEMO", "true");
  const demo = renderToStaticMarkup(createElement(DemoBanner));
  expect(demo).toContain("Demo store");
  expect(demo).toContain("add items to your cart");
  vi.stubEnv("VITE_TANCOMMERCE_DEMO", "false");
  expect(renderToStaticMarkup(createElement(DemoBanner))).toBe("");
});
