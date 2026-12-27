import { createHash, randomUUID } from "node:crypto";
import { CmsError } from "@tanstack/cms-core";
import { commitDocument, systemContext } from "@tanstack/cms-core/server";
import { z } from "zod";
import { getCheckoutStorage } from "./checkout-store.ts";
import { ucpReplayCollection } from "./collections/index.ts";

const context = systemContext("manage private UCP request replay records");
const responseSchema = z.strictObject({
  status: z
    .int()
    .min(200)
    .max(599)
    .refine((status) => status !== 204 && status !== 304),
  body: z.string().min(1).max(524_288),
});
const requestSchema = z.strictObject({
  store: z.string().min(1).max(200),
  principal: z.string().min(1).max(300),
  key: z
    .string()
    .min(1)
    .max(255)
    .regex(/^[\u0021-\u007e]+$/),
  method: z.enum(["POST", "PUT", "PATCH", "DELETE"]),
  path: z
    .string()
    .min(1)
    .max(2048)
    .startsWith("/")
    .refine(
      (path) =>
        !path.startsWith("//") &&
        !path.includes("#") &&
        Array.from(path).every((character) => {
          const code = character.charCodeAt(0);
          return code > 32 && code !== 127;
        }),
    ),
  body: z.instanceof(Uint8Array).refine((body) => body.byteLength <= 1_048_576),
});
const recordSchema = z.object({
  keyHash: z.hash("sha256"),
  requestHash: z.hash("sha256"),
  claim: z.uuid(),
  state: z.enum(["pending", "complete"]),
  response: z.preprocess(
    (value) =>
      value && typeof value === "object" && Object.keys(value).length === 0 ? undefined : value,
    responseSchema.optional(),
  ),
  _revision: z.int().positive(),
});

export type UcpReplayRequest = z.infer<typeof requestSchema>;
export type UcpReplayResponse = z.infer<typeof responseSchema>;

function digest(parts: ReadonlyArray<string>, body?: Uint8Array) {
  const hash = createHash("sha256").update(JSON.stringify(parts));
  if (body) {
    hash.update(body);
  }
  return hash.digest("hex");
}

function validResponse(value: unknown) {
  const parsed = responseSchema.safeParse(value);
  if (!parsed.success || Buffer.byteLength(parsed.data.body, "utf8") > 524_288) {
    throw new CmsError("UCP response cannot be safely replayed.", "INTERNAL");
  }
  try {
    JSON.parse(parsed.data.body);
  } catch {
    throw new CmsError("UCP response must contain JSON.", "INTERNAL");
  }
  return parsed.data;
}

/**
 * Execute a state-changing UCP request once per authenticated platform and key.
 * The host must authenticate and authorize the principal before calling this
 * function. The callback must return only response data safe to retain privately.
 */
export async function executeUcpMutation(
  input: UcpReplayRequest,
  execute: () => Promise<UcpReplayResponse>,
) {
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) {
    return { status: "invalid_request" } as const;
  }
  const { store, principal, key, method, path, body } = parsed.data;
  const keyHash = digest([store, principal, key]);
  const requestHash = digest([method, path], body);
  const id = "ucp-replay-" + keyHash;
  const claim = randomUUID();
  const storage = await getCheckoutStorage();
  async function lockAndRead() {
    return storage.transaction(async (tx) => {
      if (!tx.lockCollection) {
        throw new CmsError("UCP replay protection requires collection locking.", "NOT_CONFIGURED");
      }
      await tx.lockCollection(ucpReplayCollection.name);
      const record = await tx.getDocument(ucpReplayCollection.name, id);
      if (record) {
        const existing = recordSchema.safeParse(record.doc);
        if (record.deletedAt || !existing.success || existing.data.keyHash !== keyHash) {
          throw new CmsError("UCP replay record is unavailable.", "INTERNAL");
        }
        return { kind: "existing", existing: existing.data } as const;
      }
      await commitDocument(
        ucpReplayCollection.name,
        id,
        { keyHash, requestHash, claim, state: "pending", published: false },
        {
          ctx: context,
          actor: "tancommerce-ucp-replay",
          expectedRevision: 0,
          expectedPendingVersion: 0,
        },
      );
      return { kind: "claimed" } as const;
    });
  }
  const reservation = await lockAndRead();
  if (reservation.kind === "existing") {
    const existing = reservation.existing;
    if (existing.requestHash !== requestHash) {
      return { status: "conflict" } as const;
    }
    if (existing.state === "pending") {
      return { status: "in_progress" } as const;
    }
    if (!existing.response) {
      throw new CmsError("UCP replay response is unavailable.", "INTERNAL");
    }
    return { status: "replayed", response: validResponse(existing.response) } as const;
  }

  // An interrupted callback remains pending. Retrying it could repeat a money
  // movement, so recovery requires an operator to establish the outcome.
  const response = validResponse(await execute());
  await storage.transaction(async (tx) => {
    if (!tx.lockCollection) {
      throw new CmsError("UCP replay locking is unavailable.", "NOT_CONFIGURED");
    }
    await tx.lockCollection(ucpReplayCollection.name);
    const record = await tx.getDocument(ucpReplayCollection.name, id);
    const existing = record && recordSchema.safeParse(record.doc);
    if (
      !existing ||
      !existing.success ||
      record?.deletedAt ||
      existing.data.claim !== claim ||
      existing.data.state !== "pending" ||
      existing.data.requestHash !== requestHash
    ) {
      throw new CmsError("UCP replay claim changed.", "CONFLICT");
    }
    await commitDocument(
      ucpReplayCollection.name,
      id,
      { keyHash, requestHash, claim, state: "complete", response, published: false },
      {
        ctx: context,
        actor: "tancommerce-ucp-replay",
        expectedRevision: existing.data._revision,
        expectedPendingVersion: 0,
      },
    );
  });
  return { status: "executed", response } as const;
}
