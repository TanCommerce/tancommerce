import { commitDocument } from "@tanstack/cms-core/server";
import { expect, it } from "vite-plus/test";
import { loadPublicStoreName } from "../src/store-profile.server.ts";
import { context, origin } from "./checkout-host-fixture.ts";

it("reads the saved public name on the server and falls back for invalid profiles", async () => {
  const request = new Request(origin);
  await expect(loadPublicStoreName(request)).resolves.toBe("TanCommerce");
  await commitDocument(
    "store_settings",
    "store-profile",
    {
      key: "store_profile",
      valueJson: JSON.stringify({ name: "Clay Shop" }),
      published: false,
    },
    { ctx: context },
  );
  await expect(loadPublicStoreName(request)).resolves.toBe("Clay Shop");
  await commitDocument(
    "store_settings",
    "store-profile",
    {
      key: "store_profile",
      valueJson: "{}",
      published: false,
    },
    { ctx: context },
  );
  await expect(loadPublicStoreName(request)).resolves.toBe("TanCommerce");
});
