import { expect, it } from "vite-plus/test";
import { negotiateUcpCapabilities } from "../src/ucp-negotiation.ts";

const root = "dev.ucp.shopping.checkout";
const extension = "dev.ucp.shopping.discount";
const child = "com.example.extra";
const item = (version = "2026-04-08", parent?: string | Array<string>) => ({
  version,
  spec: "https://ucp.dev/specification",
  schema: "https://ucp.dev/schema.json",
  ...(parent ? { extends: parent } : null),
});
const profile = (
  capabilities: Record<string, Array<ReturnType<typeof item>>>,
  version = "2026-04-08",
) => ({
  ucp: { version, services: {}, payment_handlers: {}, capabilities },
});

it("selects the highest common capability version and keeps business declarations", () => {
  const business = profile({ [root]: [item("2026-01-23"), item()] });
  const platform = profile({ [root]: [item(), item("2026-01-23")] });
  expect(negotiateUcpCapabilities(business, platform, [root])).toEqual({
    status: "negotiated",
    version: "2026-04-08",
    capabilities: { [root]: [item()] },
  });
});

it("prunes orphaned extensions transitively and permits any negotiated parent", () => {
  const caps = {
    [child]: [item(undefined, extension)],
    [extension]: [item(undefined, [root, "com.example.other"])],
    [root]: [item()],
  };
  const platform = profile({ [child]: caps[child], [extension]: caps[extension] });
  expect(negotiateUcpCapabilities(profile(caps), platform, [child])).toEqual({
    status: "capabilities_incompatible",
  });
  const result = negotiateUcpCapabilities(profile(caps), profile(caps), [child]);
  expect(result).toEqual({ status: "negotiated", version: "2026-04-08", capabilities: caps });
});

it("rejects malformed profiles, unsupported protocol versions and missing required capabilities", () => {
  expect(negotiateUcpCapabilities({}, profile({}), [])).toEqual({ status: "invalid_profile" });
  expect(negotiateUcpCapabilities(profile({}), profile({}), [])).toEqual({
    status: "capabilities_incompatible",
  });
  expect(negotiateUcpCapabilities(profile({}), profile({}, "2026-01-23"), [])).toEqual({
    status: "version_unsupported",
  });
  expect(
    negotiateUcpCapabilities(
      profile({ [root]: [item()] }),
      profile({ [root]: [item("2026-01-23")] }),
      [root],
    ),
  ).toEqual({ status: "capabilities_incompatible" });
});
