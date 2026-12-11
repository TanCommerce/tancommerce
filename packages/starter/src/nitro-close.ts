import type { NitroAppPlugin } from "nitro/types";

declare global {
  var __tancommerceCloseCms: (() => Promise<void>) | undefined;
}

const closeCms: NitroAppPlugin = (app) => {
  app.hooks.hook("close", () => globalThis.__tancommerceCloseCms?.());
};

export default closeCms;
