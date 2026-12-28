import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { createServerFn, useServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { useState } from "react";
import type { FormEvent } from "react";
import { z } from "zod";
import { privateHeaders } from "../checkout-client.ts";
import { cmsCheckoutRequest } from "../checkout-host.ts";
import { Button } from "../components/ui/button.tsx";
import { Field, FieldGroup, FieldLabel } from "../components/ui/field.tsx";
import { Input } from "../components/ui/input.tsx";
import { StoreShell } from "../store-shell.tsx";

const terms = z.object({
  code: z.string(),
  status: z.enum(["active", "disabled"]),
  discountType: z.enum(["percent", "fixed_product", "fixed_cart"]),
  amount: z.int().nonnegative(),
  freeShipping: z.boolean().optional(),
  currency: z.string().optional(),
  usageLimit: z.int().nonnegative(),
  startsAt: z.iso.datetime({ offset: true }).optional(),
  expiresAt: z.iso.datetime({ offset: true }).optional(),
});
const savedCoupon = terms.extend({ couponId: z.string(), revision: z.int().positive() });
type Coupon = z.infer<typeof savedCoupon>;
const page = z.object({
  items: z.array(savedCoupon),
  nextOffset: z.int().nonnegative().nullable(),
  sellerFreeShipping: z.literal(true).optional(),
});
const searchSchema = z.object({ offset: z.int().nonnegative().max(100_000).default(0) });
const load = createServerFn({ method: "GET" })
  .validator(searchSchema)
  .handler(async ({ data }) => {
    const response = await cmsCheckoutRequest(getRequest(), "tancommerceListSellerCoupons", data);
    if (!response.ok) {
      return null;
    }
    return z.object({ result: page }).safeParse(await response.json()).data?.result ?? null;
  });

const save = createServerFn({ method: "POST" })
  .validator(
    terms.extend({ couponId: z.string().optional(), revision: z.int().positive().optional() }),
  )
  .handler(async ({ data }) => {
    const response = await cmsCheckoutRequest(
      getRequest(),
      "tancommerceSaveSellerCoupon",
      data,
      "POST",
    );
    return response.ok;
  });

export const Route = createFileRoute("/seller/coupons")({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => ({ offset: search.offset }),
  loader: ({ deps }) => load({ data: deps }),
  headers: () => privateHeaders,
  head: () => ({ meta: [{ title: "Seller coupons · TanCommerce" }] }),
  component: SellerCoupons,
});

function utcTimestamp(value: FormDataEntryValue | null) {
  if (typeof value !== "string" || !value) {
    return undefined;
  }
  return value.length === 16 ? `${value}:00Z` : `${value}Z`;
}

function utcInput(value?: string) {
  return value ? new Date(value).toISOString().slice(0, 19) : "";
}

function SellerCoupons() {
  const result = Route.useLoaderData();
  const { offset } = Route.useSearch();
  const router = useRouter();
  const saveCoupon = useServerFn(save);
  const [editing, setEditing] = useState<Coupon>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [type, setType] = useState<Coupon["discountType"]>("percent");
  const [formRevision, setFormRevision] = useState(0);

  function edit(coupon?: Coupon) {
    setEditing(coupon);
    setType(coupon?.discountType ?? "percent");
    setFormRevision((value) => value + 1);
    setMessage("");
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const startsAt = fields.get("startsAt");
    const expiresAt = fields.get("expiresAt");
    const currency = fields.get("currency");
    const payload = terms.safeParse({
      code: fields.get("code"),
      status: fields.get("status"),
      discountType: fields.get("discountType"),
      amount: Number(fields.get("amount")),
      ...(result?.sellerFreeShipping
        ? { freeShipping: fields.get("freeShipping") === "on" }
        : null),
      usageLimit: Number(fields.get("usageLimit")),
      currency: currency || undefined,
      startsAt: utcTimestamp(startsAt),
      expiresAt: utcTimestamp(expiresAt),
    });
    if (!payload.success) {
      setMessage("Check the coupon terms and try again.");
      return;
    }
    setBusy(true);
    try {
      if (
        !(await saveCoupon({
          data: {
            ...payload.data,
            ...(editing ? { couponId: editing.couponId, revision: editing.revision } : null),
          },
        }))
      ) {
        setMessage("The coupon could not be saved. Check the code, terms, and current status.");
        return;
      }
      edit();
      setMessage("Coupon saved.");
      await router.invalidate();
    } catch {
      setMessage("The coupon could not be saved. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <StoreShell>
      <main className="mx-auto w-full max-w-4xl px-4 py-10" aria-labelledby="seller-coupons-title">
        <h1 id="seller-coupons-title" className="text-3xl font-semibold">
          Seller coupons
        </h1>
        <Link to="/seller/orders" className="underline">
          Seller orders
        </Link>
        {result === null ? (
          <p role="status">Seller coupon access is unavailable for this account.</p>
        ) : (
          <div className="mt-6 grid gap-8 md:grid-cols-2">
            <section aria-label="Saved coupons">
              {result.items.length === 0 ? (
                <p>No seller coupons to show.</p>
              ) : (
                <ul className="space-y-3">
                  {result.items.map((coupon) => (
                    <li
                      key={coupon.couponId}
                      className="flex items-center justify-between gap-3 rounded-lg border p-3"
                    >
                      <span>
                        <strong>{coupon.code}</strong> · {coupon.status}
                      </span>
                      <Button
                        variant="outline"
                        type="button"
                        disabled={busy}
                        onClick={() => edit(coupon)}
                        aria-label={`Edit ${coupon.code}`}
                      >
                        Edit
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
              <nav aria-label="Coupon pages" className="mt-4 flex gap-4">
                {offset > 0 && (
                  <Link
                    className="underline"
                    to="/seller/coupons"
                    search={{ offset: Math.max(0, offset - 25) }}
                  >
                    Previous
                  </Link>
                )}
                {result.nextOffset !== null && (
                  <Link
                    className="underline"
                    to="/seller/coupons"
                    search={{ offset: result.nextOffset }}
                  >
                    Next
                  </Link>
                )}
              </nav>
            </section>
            <section aria-label={editing ? "Edit coupon" : "Create coupon"}>
              <h2 className="mb-3 text-lg font-medium">
                {editing ? "Edit coupon" : "Create coupon"}
              </h2>
              <form key={formRevision} onSubmit={(event) => void submit(event)}>
                <FieldGroup>
                  <Field>
                    <FieldLabel htmlFor="coupon-code">Code</FieldLabel>
                    <Input
                      id="coupon-code"
                      name="code"
                      required
                      maxLength={64}
                      defaultValue={editing?.code}
                      readOnly={Boolean(editing)}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="coupon-type">Discount type</FieldLabel>
                    <select
                      className="rounded border p-2"
                      id="coupon-type"
                      name="discountType"
                      value={type}
                      onChange={(event) =>
                        setType(terms.shape.discountType.parse(event.target.value))
                      }
                    >
                      <option value="percent">Percentage</option>
                      <option value="fixed_product">Fixed per item</option>
                      <option value="fixed_cart">Fixed cart discount</option>
                    </select>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="coupon-amount">
                      {type === "percent"
                        ? "Percentage in basis points (1,000 = 10%)"
                        : "Amount in minor currency units"}
                    </FieldLabel>
                    <Input
                      id="coupon-amount"
                      name="amount"
                      type="number"
                      min={result.sellerFreeShipping ? 0 : 1}
                      max={type === "percent" ? 10_000 : undefined}
                      step={1}
                      required
                      defaultValue={editing ? String(editing.amount) : ""}
                    />
                  </Field>
                  {result.sellerFreeShipping && (
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        name="freeShipping"
                        defaultChecked={editing?.freeShipping}
                      />
                      Waive shipping on my packages
                    </label>
                  )}
                  {type !== "percent" && (
                    <Field>
                      <FieldLabel htmlFor="coupon-currency">Currency code</FieldLabel>
                      <Input
                        id="coupon-currency"
                        name="currency"
                        required={!result.sellerFreeShipping}
                        pattern="[A-Z]{3}"
                        placeholder="USD"
                        defaultValue={editing?.currency}
                      />
                    </Field>
                  )}
                  <Field>
                    <FieldLabel htmlFor="coupon-limit">Usage limit (0 for unlimited)</FieldLabel>
                    <Input
                      id="coupon-limit"
                      name="usageLimit"
                      type="number"
                      min={0}
                      step={1}
                      required
                      defaultValue={String(editing?.usageLimit ?? 0)}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="coupon-start">Starts at (UTC)</FieldLabel>
                    <Input
                      id="coupon-start"
                      name="startsAt"
                      type="datetime-local"
                      step={1}
                      defaultValue={utcInput(editing?.startsAt)}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="coupon-expiry">Expires at (UTC)</FieldLabel>
                    <Input
                      id="coupon-expiry"
                      name="expiresAt"
                      type="datetime-local"
                      step={1}
                      defaultValue={utcInput(editing?.expiresAt)}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="coupon-status">Status</FieldLabel>
                    <select
                      className="rounded border p-2"
                      id="coupon-status"
                      name="status"
                      defaultValue={editing?.status ?? "active"}
                    >
                      <option value="active">Active</option>
                      <option value="disabled">Disabled</option>
                    </select>
                  </Field>
                  <div className="flex gap-3">
                    <Button type="submit" disabled={busy}>
                      {busy ? "Saving…" : "Save coupon"}
                    </Button>
                    {editing && (
                      <Button
                        type="button"
                        variant="outline"
                        disabled={busy}
                        onClick={() => edit()}
                      >
                        Cancel
                      </Button>
                    )}
                  </div>
                </FieldGroup>
              </form>
              <p role="status" className="mt-3">
                {message}
              </p>
            </section>
          </div>
        )}
      </main>
    </StoreShell>
  );
}
