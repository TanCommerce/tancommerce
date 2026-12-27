import { createCmsApiHandler } from "@tanstack/cms-api/http";
import { z } from "zod";

const defaultStoreName = "TanCommerce";
const profile = z.object({ result: z.object({ name: z.string().trim().min(1).max(120) }) });

/** Use the same narrow, public CMS operation as the storefront shell. */
export async function loadPublicStoreName(request: Request) {
  try {
    const url = new URL("/api/cms/v1/ops/tancommerceGetStoreProfile", request.url);
    url.searchParams.set("input", "{}");
    const response = await createCmsApiHandler()(new Request(url));
    if (!response.ok) {
      return defaultStoreName;
    }
    const body: unknown = await response.json();
    return profile.safeParse(body).data?.result.name ?? defaultStoreName;
  } catch {
    return defaultStoreName;
  }
}
