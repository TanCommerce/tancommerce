// @vitest-environment jsdom
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { createAgent } from "@ui-sdk/react/agent";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";
import { Site } from "../src/site.tsx";

it("hydrates the pre-rendered site and lets people navigate and close screenshots", async () => {
  HTMLElement.prototype.showPopover = function () {};
  HTMLElement.prototype.hidePopover = function () {};
  Element.prototype.getAnimations = () => [];
  Element.prototype.scrollIntoView = function () {};
  Element.prototype.checkVisibility = () => true;
  document.elementFromPoint = () => null;
  document.elementsFromPoint = () => [];
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  document.head.append(
    Object.assign(document.createElement("style"), {
      textContent: "[popover] { display: block !important }",
    }),
  );

  const html = renderToString(<Site />);
  expect(html).toContain("Commerce, built for");
  expect(html).toContain('href="screenshots/catalog.png"');
  document.body.innerHTML = `<div id="root">${html}</div>`;
  const recoverableError = vi.fn();
  const container = document.getElementById("root")!;
  let root: ReturnType<typeof hydrateRoot>;
  await act(async () => {
    root = hydrateRoot(container, <Site />, { onRecoverableError: recoverableError });
  });
  expect(recoverableError).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("link", { name: "Open full-size screenshot: Storefront" }));
  await waitFor(() =>
    expect(screen.getByRole("dialog", { hidden: true }).hasAttribute("data-open")).toBe(true),
  );
  expect(screen.getByRole("heading", { name: "Storefront" })).toBeTruthy();
  const labels = createAgent()
    .snapshot()
    .map((item) => item.label);
  expect(labels).toContain("Next screenshot");
  expect(labels).toContain("Previous screenshot");
  fireEvent.keyDown(screen.getByRole("dialog", { hidden: true }), { key: "ArrowRight" });
  expect(screen.getByRole("heading", { name: "Catalog" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Previous screenshot", hidden: true }));
  expect(screen.getByRole("heading", { name: "Storefront" })).toBeTruthy();
  fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
  await waitFor(() =>
    expect(screen.queryByRole("dialog")?.hasAttribute("data-open") ?? false).toBe(false),
  );
  await act(async () => root!.unmount());
}, 30_000);
