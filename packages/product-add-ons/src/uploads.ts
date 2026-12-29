import { z } from "zod";
import { addOnUploadId, addOnUploadMimeTypes } from "./rules.ts";

type MimeType = (typeof addOnUploadMimeTypes)[number];
type Scope = { owner: string; productId: string; groupId: string; fieldKey: string };
export type AddOnUploadRecord = Scope & {
  id: string;
  filename: string;
  mimeType: MimeType;
  size: number;
  scan: "clean" | "pending" | "rejected";
};

/** Host-owned private storage. Store must scan content before returning a clean record. */
export type AddOnUploadAdapter = {
  store(
    input: Scope & { bytes: Uint8Array; filename: string; mimeType: MimeType },
  ): Promise<AddOnUploadRecord>;
  resolve(input: Scope & { id: string }): Promise<AddOnUploadRecord | null>;
  /** Read immutable private bytes after order authorization. */
  readForOrder?(input: {
    orderId: string;
    id: string;
  }): Promise<{ record: AddOnUploadRecord; bytes: Uint8Array } | null>;
};

type FilePolicy = { maxBytes: number; mimeTypes: ReadonlyArray<MimeType> };
const recordSchema = z.object({
  owner: z.string().min(1),
  productId: z.string().min(1).max(200),
  groupId: z.string().min(1).max(200),
  fieldKey: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),
  id: addOnUploadId,
  filename: z
    .string()
    .min(1)
    .max(200)
    .refine(
      (name) =>
        name !== "." &&
        name !== ".." &&
        Array.from(name).every((character) => {
          const code = character.codePointAt(0) ?? 0;
          return code >= 32 && code !== 127 && character !== "/" && character !== "\\";
        }),
    ),
  mimeType: z.enum(addOnUploadMimeTypes),
  size: z
    .int()
    .positive()
    .max(5 * 1024 * 1024),
  scan: z.enum(["clean", "pending", "rejected"]),
});

function matches(record: z.infer<typeof recordSchema>, scope: Scope, policy: FilePolicy) {
  return (
    record.owner === scope.owner &&
    record.productId === scope.productId &&
    record.groupId === scope.groupId &&
    record.fieldKey === scope.fieldKey &&
    record.scan === "clean" &&
    record.size <= policy.maxBytes &&
    policy.mimeTypes.includes(record.mimeType)
  );
}

function sniff(bytes: Uint8Array): MimeType | null {
  if ([137, 80, 78, 71, 13, 10, 26, 10].every((value, i) => bytes[i] === value)) {
    return "image/png";
  }
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) {
    return "image/jpeg";
  }
  if ([37, 80, 68, 70, 45].every((value, i) => bytes[i] === value)) {
    return "application/pdf";
  }
  return null;
}

/** Stage a file after the host authenticates the shopper and enforces request limits. */
export async function stageScopedAddOnUpload(
  adapter: AddOnUploadAdapter,
  scope: Scope,
  policy: FilePolicy,
  file: File,
) {
  if (
    !scope.owner ||
    file.size < 1 ||
    file.size > policy.maxBytes ||
    file.size > 5 * 1024 * 1024 ||
    !recordSchema.shape.filename.safeParse(file.name).success
  ) {
    throw new Error("Invalid upload.");
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mimeType = sniff(bytes);
  if (
    bytes.length !== file.size ||
    !mimeType ||
    file.type !== mimeType ||
    !policy.mimeTypes.includes(mimeType)
  ) {
    throw new Error("Invalid upload type.");
  }
  const record = recordSchema.parse(
    await adapter.store({ ...scope, bytes, filename: file.name, mimeType }),
  );
  if (
    !matches(record, scope, policy) ||
    record.size !== bytes.length ||
    record.mimeType !== mimeType
  ) {
    throw new Error("Upload is unavailable.");
  }
  return { id: record.id, filename: record.filename };
}

export async function resolveScopedAddOnUpload(
  adapter: AddOnUploadAdapter,
  scope: Scope,
  policy: FilePolicy,
  id: unknown,
) {
  const parsedId = addOnUploadId.parse(id);
  const record = recordSchema.parse(await adapter.resolve({ ...scope, id: parsedId }));
  if (record.id !== parsedId || !matches(record, scope, policy)) {
    throw new Error("Upload is unavailable.");
  }
  return { id: record.id, filename: record.filename };
}

/** Read only the exact clean upload referenced by an authorized order line. */
export async function readScopedOrderUpload(
  adapter: AddOnUploadAdapter,
  orderId: string,
  id: string,
  groupId: string,
  fieldKey: string,
) {
  if (!adapter.readForOrder) {
    throw new Error("Upload retrieval is unavailable.");
  }
  const result = await adapter.readForOrder({ orderId, id: addOnUploadId.parse(id) });
  const record = recordSchema.parse(result?.record);
  if (
    !result ||
    record.id !== id ||
    record.groupId !== groupId ||
    record.fieldKey !== fieldKey ||
    record.scan !== "clean" ||
    result.bytes.length !== record.size ||
    sniff(result.bytes) !== record.mimeType
  ) {
    throw new Error("Upload is unavailable.");
  }
  return { bytes: result.bytes, filename: record.filename, mimeType: record.mimeType };
}
