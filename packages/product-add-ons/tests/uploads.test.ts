import { randomBytes } from "node:crypto";
import { expect, it } from "vite-plus/test";
import { resolveScopedAddOnUpload, stageScopedAddOnUpload } from "../src/uploads.ts";
import type { AddOnUploadAdapter, AddOnUploadRecord } from "../src/uploads.ts";

const scope = { owner: "shopper-a", productId: "mug", groupId: "gift", fieldKey: "art" };
const policy = { maxBytes: 1024, mimeTypes: ["image/png"] as const };
const png = () =>
  new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1])], "art.png", {
    type: "image/png",
  });

function storage() {
  const records = new Map<string, AddOnUploadRecord>();
  const adapter: AddOnUploadAdapter = {
    async store({ bytes, ...input }) {
      const record: AddOnUploadRecord = {
        ...input,
        id: randomBytes(32).toString("base64url"),
        size: bytes.length,
        scan: "clean",
      };
      records.set(record.id, record);
      return record;
    },
    async resolve({ id }) {
      return records.get(id) ?? null;
    },
  };
  return { adapter, records };
}

it("validates file content, policy and private ownership before using a stored upload", async () => {
  const { adapter, records } = storage();
  const upload = await stageScopedAddOnUpload(adapter, scope, policy, png());
  expect(await resolveScopedAddOnUpload(adapter, scope, policy, upload.id)).toEqual(upload);
  for (const changed of [
    { owner: "shopper-b" },
    { productId: "other" },
    { groupId: "other" },
    { fieldKey: "other" },
  ]) {
    await expect(
      resolveScopedAddOnUpload(adapter, { ...scope, ...changed }, policy, upload.id),
    ).rejects.toThrow();
  }
  await expect(
    resolveScopedAddOnUpload(adapter, scope, { ...policy, maxBytes: 8 }, upload.id),
  ).rejects.toThrow();
  const record = records.get(upload.id)!;
  records.set(upload.id, { ...record, scan: "pending" });
  await expect(resolveScopedAddOnUpload(adapter, scope, policy, upload.id)).rejects.toThrow();
  records.set(upload.id, { ...record, scan: "rejected" });
  await expect(resolveScopedAddOnUpload(adapter, scope, policy, upload.id)).rejects.toThrow();
  await expect(
    stageScopedAddOnUpload(
      adapter,
      scope,
      policy,
      new File(["not png"], "art.png", { type: "image/png" }),
    ),
  ).rejects.toThrow();
  await expect(
    stageScopedAddOnUpload(
      adapter,
      scope,
      policy,
      new File([await png().arrayBuffer()], "../art.png", { type: "image/png" }),
    ),
  ).rejects.toThrow();
  await expect(
    stageScopedAddOnUpload(adapter, scope, { ...policy, maxBytes: 8 }, png()),
  ).rejects.toThrow();
});

it("rejects a host store that returns unscanned or mismatched metadata", async () => {
  const { adapter } = storage();
  const bad: AddOnUploadAdapter = {
    ...adapter,
    async store(input) {
      return { ...(await adapter.store(input)), scan: "pending" };
    },
  };
  await expect(stageScopedAddOnUpload(bad, scope, policy, png())).rejects.toThrow();
});
