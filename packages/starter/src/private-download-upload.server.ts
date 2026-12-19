import { CmsError, getCmsConfig } from "@tanstack/cms-core";
import {
  assertTrustedOrigin,
  DEFAULT_MAX_UPLOAD_BYTES,
  rateLimit,
  recordAdminAudit,
  requirePermission,
  resolveMediaAdapter,
} from "@tanstack/cms-core/server";
import { digitalDownloadFileSchema } from "tancommerce/definition";

const privateUploadHeaders = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
};
const formOverheadBytes = 64 * 1024;
const filenameSchema = digitalDownloadFileSchema.shape.name;

function unavailable(status: number) {
  return new Response("Private upload unavailable.", {
    status,
    headers: privateUploadHeaders,
  });
}

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...privateUploadHeaders, "Content-Type": "application/json; charset=utf-8" },
  });
}

class UploadTooLargeError extends Error {}

async function readRequestBody(request: Request, maxRequestBytes: number) {
  const reader = request.body?.getReader();
  if (!reader) {
    return new ArrayBuffer(0);
  }

  const chunks: Array<Uint8Array> = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      total += value.byteLength;
      if (total > maxRequestBytes) {
        await reader.cancel();
        throw new UploadTooLargeError();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const body = new ArrayBuffer(total);
  const merged = new Uint8Array(body);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

function authorizedStaffSession(session: Awaited<ReturnType<typeof requirePermission>>) {
  return !session.agent && !session.scope?.apiKeyId && !session.scope?.collections;
}

/** Accept one CMS-staff upload and store it only under a private opaque media key. */
export async function handlePrivateDownloadUpload(request: Request) {
  let session: Awaited<ReturnType<typeof requirePermission>>;
  try {
    assertTrustedOrigin(request);
    session = await requirePermission("media.upload", request);
  } catch (error) {
    if (error instanceof CmsError && error.code === "RATE_LIMITED") {
      return unavailable(429);
    }
    if (error instanceof CmsError) {
      if (error.code === "UNAUTHORIZED") {
        return unavailable(401);
      }
      if (error.code === "FORBIDDEN") {
        return unavailable(403);
      }
      return unavailable(503);
    }
    return unavailable(503);
  }
  if (!authorizedStaffSession(session)) {
    return unavailable(403);
  }

  try {
    await rateLimit("upload", request, session);
  } catch (error) {
    return unavailable(error instanceof CmsError && error.code === "RATE_LIMITED" ? 429 : 503);
  }

  let maxUploadBytes: number;
  try {
    maxUploadBytes = getCmsConfig().uploads?.maxBytes ?? DEFAULT_MAX_UPLOAD_BYTES;
  } catch {
    return unavailable(503);
  }
  const maxRequestBytes = maxUploadBytes + formOverheadBytes;
  const contentType = request.headers.get("content-type") ?? "";
  if (!/^multipart\/form-data(?:;|$)/i.test(contentType)) {
    return unavailable(415);
  }
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    if (!/^\d+$/.test(contentLength)) {
      return unavailable(400);
    }
    const parsedLength = Number(contentLength);
    if (!Number.isSafeInteger(parsedLength)) {
      return unavailable(400);
    }
    if (parsedLength > maxRequestBytes) {
      return unavailable(413);
    }
  }

  let body: ArrayBuffer;
  try {
    body = await readRequestBody(request, maxRequestBytes);
  } catch (error) {
    return unavailable(error instanceof UploadTooLargeError ? 413 : 400);
  }

  let form: FormData;
  try {
    const headers = new Headers(request.headers);
    headers.delete("content-length");
    headers.delete("transfer-encoding");
    form = await new Request(request.url, { method: "POST", headers, body }).formData();
  } catch {
    return unavailable(400);
  }

  const files = form.getAll("file");
  const file = files[0];
  if (files.length !== 1 || file === undefined || typeof file === "string") {
    return unavailable(400);
  }
  if (file.size === 0) {
    return unavailable(400);
  }
  if (file.size > maxUploadBytes) {
    return unavailable(413);
  }
  const parsedName = filenameSchema.safeParse(file.name);
  if (!parsedName.success) {
    return unavailable(400);
  }

  const assetId = `download-${globalThis.crypto.randomUUID().replaceAll("-", "")}`;
  let media: ReturnType<typeof resolveMediaAdapter> | undefined;
  try {
    media = resolveMediaAdapter();
    if (media.publicUrl?.(assetId)) {
      return unavailable(503);
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    await media.put(assetId, bytes, { contentType: "application/octet-stream" });
    if (media.publicUrl?.(assetId)) {
      await media.delete(assetId);
      return unavailable(503);
    }
    try {
      await recordAdminAudit({
        action: "private-download.upload",
        target: assetId,
        session,
      });
    } catch {
      await media.delete(assetId).catch(() => undefined);
      return unavailable(503);
    }
    return jsonResponse(201, { assetId, name: parsedName.data });
  } catch {
    if (media) {
      await media.delete(assetId).catch(() => undefined);
    }
    return unavailable(503);
  }
}
