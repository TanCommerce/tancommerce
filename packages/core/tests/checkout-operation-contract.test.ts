import { agentOpSchemas } from "@tanstack/cms-core";
import { expect, it } from "vite-plus/test";
import "./checkout-fixture.ts";

it("does not expose checkout operations as agent tools by default", () => {
  const exposed = agentOpSchemas().map(({ name }) => name);
  expect(exposed.filter((name) => name.startsWith("tancommerce"))).toEqual([]);
});
