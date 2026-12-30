import { hasPermission } from "@tanstack/cms-core";
import { AdminShell } from "@tanstack/cms-ui-react/primitives";
import { createFileRoute } from "@tanstack/react-router";
import { useRef, useState } from "react";
import type { FormEvent } from "react";
import { z } from "zod";
import { checkoutCommand, privateHeaders } from "../checkout-client.ts";
import "../admin-commerce.css";

const note = z.object({
  id: z.string(),
  revision: z.int().positive(),
  targetType: z.enum(["seller", "product"]),
  targetId: z.string(),
  kind: z.enum(["note", "flag"]),
  state: z.enum(["note", "open", "solved"]),
  body: z.string(),
  source: z.literal("migrated").optional(),
  authorName: z.string(),
  at: z.int(),
  solvedBy: z.string().optional(),
  solvedAt: z.int().optional(),
  resolution: z.string().optional(),
});
const pageSchema = z.object({
  total: z.int().nonnegative(),
  openFlags: z.int().nonnegative(),
  notes: z.array(note),
});
const rollupSchema = z.object({
  products: z.array(
    z.object({
      productId: z.string(),
      total: z.int().positive(),
      openFlags: z.int().nonnegative(),
    }),
  ),
  nextOffset: z.int().nonnegative().nullable(),
});
type Target = { targetType: "seller" | "product"; targetId: string };
type Note = z.infer<typeof note>;

export const Route = createFileRoute("/admin/marketplace-notes")({
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Marketplace private notes · Admin" }] }),
  component: MarketplaceNotes,
});

function MarketplaceNotes() {
  const { session } = Route.useRouteContext();
  const [targetType, setTargetType] = useState<Target["targetType"]>("seller");
  const [targetId, setTargetId] = useState("");
  const [active, setActive] = useState<Target | null>(null);
  const [page, setPage] = useState<z.infer<typeof pageSchema> | null>(null);
  const [offset, setOffset] = useState(0);
  const [rollup, setRollup] = useState<z.infer<typeof rollupSchema> | null>(null);
  const [kind, setKind] = useState<"note" | "flag">("note");
  const [body, setBody] = useState("");
  const [editing, setEditing] = useState<Note | null>(null);
  const [solving, setSolving] = useState<Note | null>(null);
  const [resolution, setResolution] = useState("");
  const [deleting, setDeleting] = useState<Note | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const requestId = useRef<string | null>(null);
  const sequence = useRef(0);

  async function load(target: Target, start: number) {
    const token = ++sequence.current;
    const params = new URLSearchParams({
      input: JSON.stringify({ ...target, limit: 5, offset: start }),
    });
    const response = await fetch(
      "/api/cms/v1/ops/tancommerceListMarketplacePrivateNotes?" + params,
      { cache: "no-store" },
    );
    if (!response.ok) {
      throw new Error("Private notes are unavailable.");
    }
    const payload: unknown = await response.json();
    const result = z.object({ result: pageSchema }).parse(payload).result;
    if (token !== sequence.current) {
      return;
    }
    setActive(target);
    setOffset(start);
    setPage(result);
  }
  function resetEditor() {
    setBody("");
    setEditing(null);
    setSolving(null);
    setResolution("");
    setDeleting(null);
    requestId.current = null;
  }
  async function open(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setPage(null);
    setActive(null);
    setRollup(null);
    resetEditor();
    setMessage("");
    try {
      await load({ targetType, targetId: targetId.trim() }, 0);
    } catch {
      setMessage("Private notes are unavailable or access was denied.");
    } finally {
      setBusy(false);
    }
  }
  async function loadRollup(start: number) {
    if (active?.targetType !== "seller") {
      return;
    }
    setBusy(true);
    setMessage("");
    setRollup(null);
    try {
      const params = new URLSearchParams({
        input: JSON.stringify({ sellerId: active.targetId, offset: start, limit: 25 }),
      });
      const response = await fetch(
        "/api/cms/v1/ops/tancommerceListMarketplaceVendorNoteRollup?" + params,
        { cache: "no-store" },
      );
      if (!response.ok) {
        throw new Error("Product notes are unavailable.");
      }
      const payload: unknown = await response.json();
      setRollup(z.object({ result: rollupSchema }).parse(payload).result);
    } catch {
      setMessage("Product notes are unavailable or access was denied.");
    } finally {
      setBusy(false);
    }
  }
  async function openProduct(productId: string) {
    setBusy(true);
    setMessage("");
    setPage(null);
    setActive(null);
    setRollup(null);
    resetEditor();
    setTargetType("product");
    setTargetId(productId);
    try {
      await load({ targetType: "product", targetId: productId }, 0);
    } catch {
      setMessage("Private notes are unavailable or access was denied.");
    } finally {
      setBusy(false);
    }
  }
  async function navigate(start: number) {
    if (!active) {
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      resetEditor();
      await load(active, start);
    } catch {
      setMessage("Could not load the next page.");
    } finally {
      setBusy(false);
    }
  }
  async function mutate(
    operation: string,
    input: { [key: string]: string | number },
    result: z.ZodType<unknown>,
  ) {
    if (!active) {
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      await checkoutCommand(operation, { ...active, ...input }, result);
      resetEditor();
      await load(active, offset);
      setMessage("Private notes updated.");
    } catch {
      setMessage("The change could not be confirmed. Reload the notes before retrying.");
    } finally {
      setBusy(false);
    }
  }
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (editing) {
      void mutate(
        "tancommerceEditMarketplacePrivateNote",
        { id: editing.id, expectedRevision: editing.revision, body },
        note,
      );
    } else {
      requestId.current ??= crypto.randomUUID();
      void mutate(
        "tancommerceCreateMarketplacePrivateNote",
        { requestId: requestId.current, kind, body },
        note,
      );
    }
  }
  if (!hasPermission(session, "content.read")) {
    return (
      <main>
        <p>Private notes require an authorized CMS staff session.</p>
      </main>
    );
  }
  const content = (
    <div className="cms-commerce-admin">
      <h1>Marketplace private notes</h1>
      <p>Staff-only notes and red flags for a vendor or product.</p>
      <form onSubmit={(event) => void open(event)}>
        <label htmlFor="note-target-type">Target type</label>
        <select
          id="note-target-type"
          value={targetType}
          onChange={(event) => {
            const value = target.safeParse(event.currentTarget.value);
            if (value.success) {
              setTargetType(value.data);
            }
          }}
        >
          <option value="seller">Vendor</option>
          <option value="product">Product</option>
        </select>
        <label htmlFor="note-target-id">Target ID</label>
        <input
          id="note-target-id"
          required
          maxLength={256}
          value={targetId}
          onChange={(event) => setTargetId(event.currentTarget.value)}
        />
        <button disabled={busy} type="submit">
          Load private notes
        </button>
      </form>
      {active && page && (
        <>
          <h2>
            {active.targetType === "seller" ? "Vendor" : "Product"} {active.targetId}
          </h2>
          <p>
            {page.total} notes · {page.openFlags} open red flags
          </p>
          {active.targetType === "seller" && (
            <section aria-label="Products with notes">
              <button type="button" disabled={busy} onClick={() => void loadRollup(0)}>
                Products with notes
              </button>
              {rollup && (
                <>
                  {rollup.products.length === 0 && <p>No notes on products in this page.</p>}
                  <ul>
                    {rollup.products.map((product) => (
                      <li key={product.productId}>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void openProduct(product.productId)}
                        >
                          {product.productId} · {product.total} notes · {product.openFlags} open red
                          flags
                        </button>
                      </li>
                    ))}
                  </ul>
                  {rollup.nextOffset !== null && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        if (rollup.nextOffset !== null) {
                          void loadRollup(rollup.nextOffset);
                        }
                      }}
                    >
                      Next products
                    </button>
                  )}
                </>
              )}
            </section>
          )}
          <ul>
            {page.notes.map((entry) => (
              <li key={entry.id}>
                <p>
                  {entry.state === "note"
                    ? "Note"
                    : entry.state === "open"
                      ? "Open red flag"
                      : "Solved red flag"}{" "}
                  · {entry.authorName} · {new Date(entry.at).toLocaleString()}{" "}
                  {entry.source === "migrated" && "· Migrated"}
                </p>
                <p className="whitespace-pre-wrap">{entry.body}</p>
                {entry.solvedAt && (
                  <p>
                    Solved by {entry.solvedBy} · {new Date(entry.solvedAt).toLocaleString()}{" "}
                    {entry.resolution}
                  </p>
                )}
                {entry.state !== "solved" && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      resetEditor();
                      setEditing(entry);
                      setBody(entry.body);
                    }}
                  >
                    Edit
                  </button>
                )}
                {entry.state === "note" && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      resetEditor();
                      setDeleting(entry);
                    }}
                  >
                    Delete
                  </button>
                )}
                {entry.state === "open" && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      resetEditor();
                      setSolving(entry);
                    }}
                  >
                    Solve flag
                  </button>
                )}
              </li>
            ))}
          </ul>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={busy || offset === 0}
              onClick={() => void navigate(Math.max(0, offset - 5))}
            >
              Previous
            </button>
            <button
              type="button"
              disabled={busy || offset + 5 >= page.total}
              onClick={() => void navigate(offset + 5)}
            >
              Next
            </button>
          </div>
          {deleting ? (
            <p>
              Delete this note?{" "}
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void mutate(
                    "tancommerceDeleteMarketplacePrivateNote",
                    { id: deleting.id, expectedRevision: deleting.revision },
                    z.object({ deleted: z.literal(true) }),
                  )
                }
              >
                Confirm deletion
              </button>
              <button type="button" onClick={resetEditor}>
                Cancel
              </button>
            </p>
          ) : solving ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void mutate(
                  "tancommerceSolveMarketplaceRedFlag",
                  { id: solving.id, expectedRevision: solving.revision, resolution },
                  note,
                );
              }}
            >
              <label htmlFor="note-resolution">Resolution (optional)</label>
              <textarea
                id="note-resolution"
                maxLength={4000}
                value={resolution}
                onChange={(event) => setResolution(event.currentTarget.value)}
              />
              <button disabled={busy} type="submit">
                Confirm solution
              </button>
              <button type="button" onClick={resetEditor}>
                Cancel
              </button>
            </form>
          ) : (
            <form onSubmit={save}>
              <h3>{editing ? "Edit private note" : "Add private note"}</h3>
              {!editing && (
                <>
                  <label htmlFor="note-kind">Type</label>
                  <select
                    id="note-kind"
                    value={kind}
                    onChange={(event) => {
                      if (
                        event.currentTarget.value === "note" ||
                        event.currentTarget.value === "flag"
                      ) {
                        setKind(event.currentTarget.value);
                      }
                      requestId.current = null;
                    }}
                  >
                    <option value="note">Note</option>
                    <option value="flag">Red flag</option>
                  </select>
                </>
              )}
              <label htmlFor="note-body">Private text</label>
              <textarea
                id="note-body"
                required
                maxLength={4000}
                value={body}
                onChange={(event) => {
                  setBody(event.currentTarget.value);
                  requestId.current = null;
                }}
              />
              <button disabled={busy} type="submit">
                {editing ? "Save changes" : "Add note"}
              </button>
              {editing && (
                <button type="button" onClick={resetEditor}>
                  Cancel
                </button>
              )}
            </form>
          )}
        </>
      )}
      <p role="status">{message}</p>
    </div>
  );
  return hasPermission(session, "content.read") ? (
    <AdminShell>{content}</AdminShell>
  ) : (
    <main>{content}</main>
  );
}

const target = z.enum(["seller", "product"]);
