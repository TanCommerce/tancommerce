import { CmsError } from "@tanstack/cms-core";
import type { StorageAdapter } from "@tanstack/cms-core/server";
import { z } from "zod";

type Transaction = Parameters<Parameters<StorageAdapter["transaction"]>[0]>[0];
type DocumentRecord = NonNullable<Awaited<ReturnType<StorageAdapter["getDocument"]>>>;
type DocumentData = DocumentRecord["doc"];
const documentData = z.record(z.string(), z.json());

/**
 * Write a server-owned document through the caller's transaction.
 * The caller owns authorization and field validation for the system operation.
 */
export async function putTransactionalDocument(input: {
  tx: Transaction;
  collection: string;
  id: string;
  title: string;
  existing: DocumentRecord | null;
  expectedRevision: number;
  document: unknown;
}) {
  const currentRevision = input.existing
    ? z.int().nonnegative().parse(input.existing.doc._revision)
    : 0;
  if (input.existing?.deletedAt || currentRevision !== input.expectedRevision) {
    throw new CmsError("The document changed before it could be saved.", "CONFLICT");
  }
  const pending = await input.tx.getPendingFor(input.collection, input.id);
  if (pending) {
    throw new CmsError("The document has a pending authoring change.", "CONFLICT");
  }
  const updatedAt = new Date().toISOString();
  const incoming = documentData.parse(input.document);
  const next: DocumentData = {
    ...(input.existing?.doc ?? {}),
    ...incoming,
    createdAt: input.existing?.doc.createdAt ?? incoming.createdAt ?? updatedAt,
    updatedAt,
    _revision: currentRevision + 1,
  };
  const published = next["published"] === true;
  const locale = typeof next["locale"] === "string" ? next["locale"] : "en";
  const slug = typeof next["slug"] === "string" ? next["slug"] : null;
  const publishAt = typeof next["publishAt"] === "string" ? next["publishAt"] : null;
  const unpublishAt = typeof next["unpublishAt"] === "string" ? next["unpublishAt"] : null;
  const deletedAt = typeof next["deletedAt"] === "string" ? next["deletedAt"] : null;
  await input.tx.putDocument(
    { collection: input.collection, id: input.id, updatedAt, doc: next },
    { published, locale, slug, title: input.title, publishAt, unpublishAt, deletedAt },
  );
  return next;
}
