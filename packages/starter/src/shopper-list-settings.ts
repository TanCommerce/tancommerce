import { createServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";

const shopperListsStatus = createServerFn({ method: "GET" }).handler(async () => {
  const { storefrontShopperListsEnabled } = await import("./shopper-list-settings.server.ts");
  return storefrontShopperListsEnabled();
});

export function useShopperListsEnabled() {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const value = await shopperListsStatus();
        if (active) {
          setEnabled(value === true);
        }
      } catch {
        if (active) {
          setEnabled(false);
        }
      }
    })();
    return () => {
      active = false;
    };
  }, []);
  return enabled;
}
