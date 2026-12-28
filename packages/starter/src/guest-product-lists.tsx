import { useState, useSyncExternalStore } from "react";
import type { FormEvent } from "react";
import {
  guestProductListsSnapshot,
  parseGuestProductLists,
  readGuestProductLists,
  subscribeGuestProductLists,
  writeGuestProductLists,
} from "./guest-product-lists.ts";
import type { GuestProductList } from "./guest-product-lists.ts";

export function GuestProductLists({
  product,
  onImport,
}: {
  product?: string;
  onImport?: (list: GuestProductList) => Promise<boolean>;
}) {
  const snapshot = useSyncExternalStore(
    subscribeGuestProductLists,
    guestProductListsSnapshot,
    () => null,
  );
  const lists = parseGuestProductLists(snapshot);
  const [name, setName] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  function save(next: Array<GuestProductList>) {
    if (!writeGuestProductLists(next)) {
      setMessage("Browser storage is unavailable or the list limit was reached.");
      return false;
    }
    setMessage("Browser lists updated.");
    return true;
  }

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim()) {
      return;
    }
    try {
      if (
        save([
          ...lists,
          { id: crypto.randomUUID(), name: name.trim(), productIds: product ? [product] : [] },
        ])
      ) {
        setName("");
      }
    } catch {
      setMessage("Browser list creation is unavailable in this context.");
    }
  }

  async function importList(list: GuestProductList) {
    if (!onImport) {
      return;
    }
    setBusy(true);
    try {
      if (await onImport(list)) {
        const current = readGuestProductLists();
        const currentList = current.find(({ id }) => id === list.id);
        if (currentList && JSON.stringify(currentList) !== JSON.stringify(list)) {
          setMessage("List copied to your account. The browser list changed and was kept.");
        } else if (save(current.filter(({ id }) => id !== list.id))) {
          setMessage("List moved to your account.");
        }
      }
    } finally {
      setBusy(false);
    }
  }

  if (onImport && !lists.length) {
    return null;
  }
  return (
    <section className="flex flex-col gap-3">
      <h2>Browser saved products</h2>
      <p>These lists are stored in this browser. Anyone using this browser can see them.</p>
      {!onImport && (
        <form onSubmit={create}>
          <label>
            New browser list name
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={100}
              required
            />
          </label>
          <button type="submit" disabled={lists.length >= 20}>
            Create browser list
          </button>
        </form>
      )}
      {lists.map((list) => (
        <section key={list.id}>
          <h3>{list.name}</h3>
          {renaming === list.id ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (
                  newName.trim() &&
                  save(
                    lists.map((entry) =>
                      entry.id === list.id ? { ...entry, name: newName.trim() } : entry,
                    ),
                  )
                ) {
                  setRenaming(null);
                }
              }}
            >
              <label>
                List name{" "}
                <input
                  value={newName}
                  onChange={(event) => setNewName(event.target.value)}
                  maxLength={100}
                  required
                />
              </label>
              <button type="submit">Save name</button>
              <button type="button" onClick={() => setRenaming(null)}>
                Cancel
              </button>
            </form>
          ) : (
            <button
              type="button"
              onClick={() => {
                setRenaming(list.id);
                setNewName(list.name);
              }}
            >
              Rename browser list
            </button>
          )}
          {!onImport && product && !list.productIds.includes(product) && (
            <button
              type="button"
              onClick={() =>
                save(
                  lists.map((entry) =>
                    entry.id === list.id
                      ? { ...entry, productIds: [...entry.productIds, product] }
                      : entry,
                  ),
                )
              }
            >
              Add selected product
            </button>
          )}
          <ul>
            {list.productIds.map((id) => (
              <li key={id}>
                <a href={"/products/" + encodeURIComponent(id)}>{id}</a>{" "}
                {
                  <button
                    type="button"
                    aria-label={"Remove " + id}
                    disabled={busy}
                    onClick={() =>
                      save(
                        lists.map((entry) =>
                          entry.id === list.id
                            ? {
                                ...entry,
                                productIds: entry.productIds.filter((value) => value !== id),
                              }
                            : entry,
                        ),
                      )
                    }
                  >
                    Remove
                  </button>
                }
              </li>
            ))}
          </ul>
          {onImport && (
            <button type="button" disabled={busy} onClick={() => void importList(list)}>
              Move to account
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => save(lists.filter(({ id }) => id !== list.id))}
          >
            Delete browser list
          </button>
        </section>
      ))}
      <p role="status">{message}</p>
    </section>
  );
}
