import { createServerFn, useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";

const shopperListsStatus = createServerFn({ method: "GET" }).handler(async () => {
  const { storefrontShopperListsEnabled } = await import("./shopper-list-settings.server.ts");
  return storefrontShopperListsEnabled();
});

export function useShopperListsEnabled() {
  const check = useServerFn(shopperListsStatus);
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let active = true;
    void check().then(
      (value) => {
        if (active) {
          setEnabled(value === true);
        }
      },
      () => {
        if (active) {
          setEnabled(false);
        }
      },
    );
    return () => {
      active = false;
    };
  }, [check]);
  return enabled;
}
