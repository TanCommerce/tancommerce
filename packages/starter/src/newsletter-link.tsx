import { createServerFn, useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";

const newsletterStatus = createServerFn({ method: "GET" }).handler(async () => {
  const { hasNewsletter } = await import("./newsletter.server.ts");
  return hasNewsletter();
});

export function NewsletterLink() {
  const checkNewsletter = useServerFn(newsletterStatus);
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const enabled = await checkNewsletter();
        if (active) {
          setAvailable(enabled === true);
        }
      } catch {
        if (active) {
          setAvailable(false);
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [checkNewsletter]);
  return available ? <a href="/newsletter">Newsletter</a> : null;
}
