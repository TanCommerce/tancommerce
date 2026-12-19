import { getCmsConfig } from "@tanstack/cms-core";
import { listAudit, resolveMediaAdapter } from "@tanstack/cms-core/server";
import { handleMediaApi } from "@tanstack/cms-api/http";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import "./checkout-host-fixture.ts";
import { origin } from "./checkout-host-fixture.ts";
import { handlePrivateDownloadUpload } from "../src/private-download-upload.server.ts";

function uploadRequest(options?: { cookie?: string; origin?: string; file?: File }) {
  const form = new FormData();
  form.set("file", options?.file ?? new File(["Private guide"], "Product guide.pdf"));
  return new Request(`${origin}/api/private-download-files`, {
    method: "POST",
    headers: {
      ...(options?.origin === undefined ? { origin } : { origin: options.origin }),
      ...(options?.cookie ? { cookie: options.cookie } : null),
    },
    body: form,
  });
}

it("uploads private product files through the CMS media adapter without publishing a media URL", async () => {
  const response = await handlePrivateDownloadUpload(
    uploadRequest({ cookie: "test-staff=editor" }),
  );
  expect(response.status).toBe(201);
  const uploaded = z.object({ assetId: z.string(), name: z.string() }).parse(await response.json());
  expect(uploaded).toMatchObject({ name: "Product guide.pdf" });
  expect(uploaded.assetId).toMatch(/^download-[A-Fa-f0-9]{32}$/);

  const media = resolveMediaAdapter();
  const stored = await media.get(uploaded.assetId);
  expect(stored?.bytes).toEqual(new TextEncoder().encode("Private guide"));
  expect(await listAudit()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ action: "private-download.upload", target: uploaded.assetId }),
    ]),
  );

  const publicResponse = await handleMediaApi(
    new Request(`${origin}/api/media/${uploaded.assetId}`),
    uploaded.assetId,
  );
  expect(publicResponse.status).toBe(404);
});

it("rejects unauthenticated and cross-origin uploads without writing an object", async () => {
  expect((await handlePrivateDownloadUpload(uploadRequest())).status).toBe(401);
  expect(
    (
      await handlePrivateDownloadUpload(
        uploadRequest({ cookie: "test-staff=admin", origin: "https://attacker.example.test" }),
      )
    ).status,
  ).toBe(403);
  const media = resolveMediaAdapter();
  const keys = [];
  for await (const item of media.list?.() ?? []) {
    if (item.key.startsWith("download-")) {
      keys.push(item.key);
    }
  }
  expect(keys).toEqual([]);
});

it("honors the CMS upload rate limit before storing a file", async () => {
  const config = getCmsConfig();
  const originalSecurity = config.security;
  config.security = {
    ...originalSecurity,
    rateLimits: {
      ...originalSecurity?.rateLimits,
      upload: { limit: 0, windowMs: 60_000 },
    },
  };
  try {
    const response = await handlePrivateDownloadUpload(
      uploadRequest({ cookie: "test-staff=admin" }),
    );
    expect(response.status).toBe(429);
    const keys = [];
    for await (const item of resolveMediaAdapter().list?.() ?? []) {
      if (item.key.startsWith("download-")) {
        keys.push(item.key);
      }
    }
    expect(keys).toEqual([]);
  } finally {
    config.security = originalSecurity;
  }
});

it("rejects an oversized request before parsing multipart data", async () => {
  const response = await handlePrivateDownloadUpload(
    new Request(`${origin}/api/private-download-files`, {
      method: "POST",
      headers: {
        origin,
        cookie: "test-staff=admin",
        "content-type": "multipart/form-data; boundary=limited",
        "content-length": "999999999",
      },
      body: "--limited--\r\n",
    }),
  );
  expect(response.status).toBe(413);
});

it("uses the host CMS upload limit and rejects empty files", async () => {
  const config = getCmsConfig();
  const originalUploads = config.uploads;
  config.uploads = { ...originalUploads, maxBytes: 4 };
  try {
    const oversized = await handlePrivateDownloadUpload(
      uploadRequest({ cookie: "test-staff=admin", file: new File(["12345"], "large.bin") }),
    );
    expect(oversized.status).toBe(413);

    const unboundedRequest = new Request(`${origin}/api/private-download-files`, {
      method: "POST",
      headers: {
        origin,
        cookie: "test-staff=admin",
        "content-type": "multipart/form-data; boundary=limited",
      },
      body: new Uint8Array(4 + 64 * 1024 + 1),
    });
    expect(unboundedRequest.headers.has("content-length")).toBe(false);
    expect((await handlePrivateDownloadUpload(unboundedRequest)).status).toBe(413);

    const empty = await handlePrivateDownloadUpload(
      uploadRequest({ cookie: "test-staff=admin", file: new File([], "empty.bin") }),
    );
    expect(empty.status).toBe(400);
  } finally {
    config.uploads = originalUploads;
  }
});

it("rejects file names containing paths before storing bytes", async () => {
  const response = await handlePrivateDownloadUpload(
    uploadRequest({ cookie: "test-staff=admin", file: new File(["private"], "../guide.pdf") }),
  );
  expect(response.status).toBe(400);
  const keys = [];
  for await (const item of resolveMediaAdapter().list?.() ?? []) {
    if (item.key.startsWith("download-")) {
      keys.push(item.key);
    }
  }
  expect(keys).toEqual([]);
});

it("fails closed when the configured CMS media adapter would expose an uploaded object publicly", async () => {
  const media = resolveMediaAdapter();
  const originalPublicUrl = media.publicUrl;
  media.publicUrl = () => "https://public.example.test/download";
  try {
    const response = await handlePrivateDownloadUpload(
      uploadRequest({ cookie: "test-staff=admin" }),
    );
    expect(response.status).toBe(503);
    const keys = [];
    for await (const item of media.list?.() ?? []) {
      if (item.key.startsWith("download-")) {
        keys.push(item.key);
      }
    }
    expect(keys).toEqual([]);
  } finally {
    media.publicUrl = originalPublicUrl;
  }
});

it("rejects malformed upload requests without exposing the adapter error", async () => {
  const response = await handlePrivateDownloadUpload(
    new Request(`${origin}/api/private-download-files`, {
      method: "POST",
      headers: { origin, cookie: "test-staff=admin", "content-type": "application/json" },
      body: JSON.stringify({ assetId: "public-url-controlled-by-client" }),
    }),
  );
  expect(response.status).toBe(415);
  expect(await response.text()).toBe("Private upload unavailable.");
  expect(response.headers.get("cache-control")).toBe("private, no-store");
});

it("does not accept shopper or client supplied asset identifiers", async () => {
  const media = resolveMediaAdapter();
  const request = uploadRequest({ cookie: "test-staff=admin" });
  const form = new FormData();
  form.set("assetId", "download-attacker-controlled");
  form.set("file", new File(["Private guide"], "Product guide.pdf"));
  const response = await handlePrivateDownloadUpload(
    new Request(request.url, {
      method: "POST",
      headers: { origin, cookie: "test-staff=admin" },
      body: form,
    }),
  );
  expect(response.status).toBe(201);
  const uploaded = z.object({ assetId: z.string() }).parse(await response.json());
  expect(uploaded.assetId).not.toBe("download-attacker-controlled");
  expect(await media.get("download-attacker-controlled")).toBeNull();
});
