import { createElement } from "react";
// @vitest-environment jsdom
import { createAgent } from "@ui-sdk/react/agent";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vite-plus/test";
import { CartAction } from "../src/routes/cart-actions.tsx";

afterEach(cleanup);

it("exposes a named add-to-cart action with the selected variant", async () => {
  const agent = createAgent();
  const { container } = render(createElement(CartAction, { variantId: "sand" }));
  const form = container.querySelector("form");
  expect(form).not.toBeNull();
  let submitted: FormData | undefined;
  form?.addEventListener("submit", (event) => {
    event.preventDefault();
    submitted = new FormData(form, event.submitter);
  });
  expect(screen.getByRole("button", { name: "Add sand to cart" })).toBeTruthy();
  const labels = agent
    .snapshot()
    .filter((entry) => !entry.offPage)
    .map((entry) => entry.label);
  expect(labels).toContain("Add sand to cart");
  const result = await agent.act({ steps: [{ ref: "Add sand to cart", action: "press" }] });
  expect(result.ok, result.error?.message).toBe(true);
  expect(submitted?.get("variantId")).toBe("sand");
});
