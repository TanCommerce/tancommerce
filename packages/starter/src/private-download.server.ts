import { CmsError } from "@tanstack/cms-core";
import { resolveMediaAdapter } from "@tanstack/cms-core/server";
import {
  consumeOwnedDownloadDelivery,
  consumeRecoveredDownloadDelivery,
  prepareOwnedDownloadDelivery,
  prepareRecoveredDownloadDelivery,
} from "tancommerce";
import type { AuthorizedDownload, PendingDownloadDelivery } from "tancommerce";
import { z } from "zod";
import { commerce } from "./cms.definition.ts";
import { getShopperIdentity } from "./shopper-session.ts";
import { recoveryOptions } from "./checkout-host.ts";

const grantIdSchema = z.string().regex(/^download-[a-f0-9]{64}$/);
// Starter downloads use opaque, extensionless keys so the CMS public media
// route cannot infer or adopt them as public assets.
const assetKeySchema = z.string().regex(/^download-[A-Za-z0-9_-]{12,120}$/);

const unavailable = () =>
  new Response("Download unavailable.", {
    status: 404,
    headers: privateDownloadHeaders,
  });

const privateDownloadHeaders = {
  "Cache-Control": "private, no-store, no-transform",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

function contentDisposition(fileName: string) {
  const fallback =
    fileName
      .replaceAll(/[^\u0020-\u007E]|["\\/;\r\n]/g, "_")
      .trim()
      .slice(0, 160) || "download";
  const safeFileName = new TextDecoder().decode(new TextEncoder().encode(fileName));
  const encoded = encodeURIComponent(safeFileName).replaceAll(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

function contentType(value: string | undefined) {
  return value && /^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(value)
    ? value
    : "application/octet-stream";
}

/** Authorize a shopper grant before reading bytes from the host's CMS media adapter. */
export async function handleStarterPrivateDownload(request: Request, grantId: string) {
  let owner: string | null;
  try {
    owner = (await getShopperIdentity(request))?.owner ?? null;
  } catch {
    return new Response("Download service unavailable.", {
      status: 503,
      headers: privateDownloadHeaders,
    });
  }
  if (!owner || !grantIdSchema.safeParse(grantId).success) {
    return unavailable();
  }

  return deliverPrivateDownload({
    prepare: () => prepareOwnedDownloadDelivery(commerce.name, owner, grantId),
    consume: (count) => consumeOwnedDownloadDelivery(commerce.name, owner, grantId, count),
  });
}

/** Resolve the recovered order cookie again before consuming the private grant. */
export async function handleStarterRecoveredDownload(request: Request, grantId: string) {
  const options = recoveryOptions();
  if (!options || !grantIdSchema.safeParse(grantId).success) {
    return unavailable();
  }
  return deliverPrivateDownload({
    prepare: () => prepareRecoveredDownloadDelivery(request, options, grantId),
    consume: (count) =>
      consumeRecoveredDownloadDelivery(commerce.name, request, options, grantId, count),
  });
}

async function deliverPrivateDownload(access: {
  prepare: () => Promise<PendingDownloadDelivery>;
  consume: (count: number) => Promise<AuthorizedDownload>;
}) {
  let pending: PendingDownloadDelivery;
  try {
    pending = await access.prepare();
  } catch (error) {
    if (error instanceof CmsError && ["NOT_FOUND", "CONFLICT"].includes(error.code)) {
      return unavailable();
    }
    return new Response("Download service unavailable.", {
      status: 503,
      headers: privateDownloadHeaders,
    });
  }

  if (!assetKeySchema.safeParse(pending.assetId).success) {
    return unavailable();
  }

  try {
    const media = resolveMediaAdapter();
    if (media.publicUrl?.(pending.assetId)) {
      return new Response("Private downloads require a non-public media adapter.", {
        status: 503,
        headers: privateDownloadHeaders,
      });
    }
    const file = await media.get(pending.assetId);
    if (!file) {
      return unavailable();
    }
    const headers = new Headers(privateDownloadHeaders);
    headers.set("Content-Disposition", contentDisposition(pending.fileName));
    headers.set("Content-Type", contentType(file.contentType));
    headers.set("Content-Length", String(file.bytes.byteLength));
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(file.bytes);
        controller.close();
      },
    });
    const response = new Response(body, { status: 200, headers });
    await access.consume(pending.expectedDownloadCount);
    return response;
  } catch (error) {
    if (error instanceof CmsError && error.code === "NOT_FOUND") {
      return unavailable();
    }
    return new Response("Download service unavailable.", {
      status: 503,
      headers: privateDownloadHeaders,
    });
  }
}
