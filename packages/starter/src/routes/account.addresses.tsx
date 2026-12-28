import { createFileRoute, useRouter } from "@tanstack/react-router";
import { createServerFn, useServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { useState } from "react";
import type { FormEvent } from "react";
import { z } from "zod";
import {
  shopperAddressBookSchema,
  shopperAddressKindSchema,
  shopperAddressSchema,
} from "tancommerce/shopper-address";
import type { ShopperAddress, ShopperAddressKind } from "tancommerce/shopper-address";
import { Button } from "../components/ui/button.tsx";
import { Card, CardContent } from "../components/ui/card.tsx";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "../components/ui/field.tsx";
import { Input } from "../components/ui/input.tsx";
import { cmsCheckoutRequest, saveShopperAddress } from "../checkout-host.ts";
import { readSavedShippingAddresses } from "../saved-shipping-addresses.server.ts";
import { savedAddressLabel, savedShippingAddresses } from "../saved-shipping-addresses.ts";
import type { SavedShippingAddresses } from "../saved-shipping-addresses.ts";
import { checkoutCommand, privateHeaders } from "../checkout-client.ts";
import { getShopperIdentity } from "../shopper-session.ts";
import { StoreShell } from "../store-shell.tsx";
import "./storefront.css";

const loadAddresses = createServerFn({ method: "GET" }).handler(async () => {
  const request = getRequest();
  try {
    const identity = await getShopperIdentity(request);
    if (!identity || identity.kind !== "account") {
      return { status: "account-required" as const, billing: null, shipping: null };
    }

    const response = await cmsCheckoutRequest(request, "tancommerceGetMyAddresses", {});
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      return { status: "unavailable" as const, billing: null, shipping: null };
    }
    const status = z.object({ result: z.object({ configured: z.boolean() }) }).safeParse(body);
    if (!status.success) {
      return { status: "unavailable" as const, billing: null, shipping: null };
    }
    if (!status.data.result.configured) {
      return { status: "unconfigured" as const, billing: null, shipping: null };
    }
    const addresses = z
      .strictObject({
        result: z.strictObject({
          configured: z.literal(true),
          billing: shopperAddressBookSchema.shape.billing,
          billingConfigured: z.boolean().optional(),
          shipping: shopperAddressBookSchema.shape.shipping,
        }),
      })
      .safeParse(body);
    if (!addresses.success) {
      return { status: "unavailable" as const, billing: null, shipping: null };
    }
    return {
      status: "ready" as const,
      ...addresses.data.result,
      shippingBook: await readSavedShippingAddresses(request),
    };
  } catch {
    return { status: "unavailable" as const, billing: null, shipping: null };
  }
});

const saveAddress = createServerFn({ method: "POST" })
  .validator(
    z.strictObject({
      kind: shopperAddressKindSchema,
      address: shopperAddressSchema.nullable(),
    }),
  )
  .handler(async ({ data }) => {
    const response = await saveShopperAddress(getRequest(), data.kind, data.address);
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const message = z.object({ error: z.object({ message: z.string() }) }).safeParse(body).data
        ?.error.message;
      throw new Error(message ?? "The address could not be updated.");
    }
    if (!z.object({ result: z.object({ saved: z.literal(true) }) }).safeParse(body).success) {
      throw new Error("The address update could not be confirmed.");
    }
    return { saved: true };
  });

export const Route = createFileRoute("/account/addresses")({
  loader: () => loadAddresses(),
  headers: () => privateHeaders,
  head: () => ({
    meta: [{ title: "Your addresses · TanCommerce" }, { name: "referrer", content: "no-referrer" }],
  }),
  component: ShopperAddresses,
});

const fields = [
  { key: "firstName", label: "First name", autocomplete: "given-name", required: true, max: 100 },
  { key: "lastName", label: "Last name", autocomplete: "family-name", required: true, max: 100 },
  { key: "company", label: "Company", autocomplete: "organization", max: 100 },
  {
    key: "address1",
    label: "Address line 1",
    autocomplete: "address-line1",
    required: true,
    max: 200,
  },
  { key: "address2", label: "Address line 2", autocomplete: "address-line2", max: 200 },
  { key: "city", label: "City", autocomplete: "address-level2", required: true, max: 100 },
  { key: "region", label: "State or region", autocomplete: "address-level1", max: 100 },
  { key: "postcode", label: "Postal code", autocomplete: "postal-code", max: 32 },
  { key: "country", label: "Country code", autocomplete: "country", required: true, max: 2 },
  { key: "phone", label: "Phone", autocomplete: "tel", max: 40 },
] as const;

type AddressFields = Record<(typeof fields)[number]["key"], string>;

function toFields(address: ShopperAddress | null): AddressFields {
  return {
    firstName: address?.firstName ?? "",
    lastName: address?.lastName ?? "",
    company: address?.company ?? "",
    address1: address?.address1 ?? "",
    address2: address?.address2 ?? "",
    city: address?.city ?? "",
    region: address?.region ?? "",
    postcode: address?.postcode ?? "",
    country: address?.country ?? "",
    phone: address?.phone ?? "",
  };
}

function ShopperAddresses() {
  const result = Route.useLoaderData();
  return (
    <StoreShell>
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 py-10 sm:py-16">
        <a href="/account/orders">Back to your orders</a>
        <h1 className="m-0 text-3xl font-semibold tracking-tight sm:text-4xl">Your addresses</h1>
        {result.status === "account-required" ? (
          <Card>
            <CardContent className="flex flex-col gap-3">
              <h2 className="m-0 text-lg font-semibold">Sign in to manage addresses</h2>
              <p className="m-0 text-muted-foreground">
                Saved addresses are available to signed-in shoppers through the host application.
                Guest checkout does not create a reusable address book.
              </p>
            </CardContent>
          </Card>
        ) : result.status === "unconfigured" ? (
          <Card>
            <CardContent className="flex flex-col gap-3">
              <h2 className="m-0 text-lg font-semibold">Address storage is not configured</h2>
              <p className="m-0 text-muted-foreground">
                The host application must connect its shopper account store before saved addresses
                can be managed here.
              </p>
            </CardContent>
          </Card>
        ) : result.status === "unavailable" ? (
          <p role="status">Saved addresses are unavailable right now. Try again later.</p>
        ) : (
          <>
            {result.billingConfigured === undefined && (
              <p className="m-0 text-sm text-muted-foreground">
                Your host application stores these addresses with your account. Email and sign-in
                details remain managed by the host.
              </p>
            )}
            {result.billingConfigured !== false && (
              <AddressForm kind="billing" address={result.billing} />
            )}
            {result.shippingBook ? (
              <ShippingAddressBook book={result.shippingBook} />
            ) : result.billingConfigured !== undefined ? (
              <p role="status">Saved shipping addresses are unavailable right now.</p>
            ) : (
              <AddressForm kind="shipping" address={result.shipping} />
            )}
          </>
        )}
      </div>
    </StoreShell>
  );
}

function ShippingAddressBook({ book }: { book: SavedShippingAddresses }) {
  const router = useRouter();
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const entry = book.addresses.find(({ id }) => id === editing);

  async function update(operation: string, input: { id: string }, success: string) {
    setBusy(true);
    setMessage("");
    try {
      await checkoutCommand(operation, input, savedShippingAddresses);
      if (editing === input.id && operation === "tancommerceDeleteMyShippingAddress") {
        setEditing(null);
      }
      await router.invalidate();
      setMessage(success);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "The address could not be updated.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="shipping-address-book" className="flex flex-col gap-4">
      <h2 id="shipping-address-book" className="m-0 text-xl font-semibold">
        Saved shipping addresses
      </h2>
      {book.addresses.length === 0 && <p>No saved shipping addresses.</p>}
      <ul className="m-0 flex list-none flex-col gap-3 p-0">
        {book.addresses.map(({ id, address }) => (
          <li key={id}>
            <Card>
              <CardContent className="flex flex-col gap-3">
                <p className="m-0">
                  {savedAddressLabel(address)}
                  {book.defaultId === id ? " (default)" : ""}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    disabled={busy || editing !== null}
                    onClick={() => setEditing(id)}
                    aria-label={`Edit ${address.address1}`}
                  >
                    Edit
                  </Button>
                  {book.defaultId !== id && (
                    <Button
                      variant="outline"
                      disabled={busy || editing !== null}
                      onClick={() =>
                        void update(
                          "tancommerceSetDefaultShippingAddress",
                          { id },
                          "Default shipping address updated.",
                        )
                      }
                      aria-label={`Make ${address.address1} default`}
                    >
                      Make default
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    disabled={busy || editing !== null}
                    onClick={() =>
                      void update(
                        "tancommerceDeleteMyShippingAddress",
                        { id },
                        "Shipping address removed.",
                      )
                    }
                    aria-label={`Delete ${address.address1}`}
                  >
                    Delete
                  </Button>
                </div>
              </CardContent>
            </Card>
          </li>
        ))}
      </ul>
      {editing === null && (
        <Button
          className="self-start"
          variant="outline"
          disabled={busy || book.addresses.length >= 10}
          onClick={() => setEditing("new")}
        >
          Add shipping address
        </Button>
      )}
      {editing !== null && (
        <AddressForm
          key={editing}
          kind="shipping"
          address={entry?.address ?? null}
          onCancel={() => setEditing(null)}
          onSave={async (address) => {
            await checkoutCommand(
              "tancommerceSaveMyShippingAddress",
              { id: entry?.id, address: { ...address }, makeDefault: book.addresses.length === 0 },
              savedShippingAddresses,
            );
            await router.invalidate();
            setEditing(null);
            setMessage("Shipping address saved.");
          }}
        />
      )}
      {message && <p role="status">{message}</p>}
    </section>
  );
}

function AddressForm({
  kind,
  address,
  onSave,
  onCancel,
}: {
  kind: ShopperAddressKind;
  address: ShopperAddress | null;
  onSave?: (address: ShopperAddress) => Promise<void>;
  onCancel?: () => void;
}) {
  const router = useRouter();
  const save = useServerFn(saveAddress);
  const [values, setValues] = useState(() => toFields(address));
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const label = kind === "billing" ? "Billing" : "Shipping";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage("");
    const parsed = shopperAddressSchema.safeParse(values);
    if (!parsed.success) {
      setMessage(
        "Enter a first name, last name, street address, city, and two-letter country code.",
      );
      return;
    }
    setBusy(true);
    try {
      if (onSave) {
        await onSave(parsed.data);
      } else {
        await save({ data: { kind, address: parsed.data } });
        setMessage(`${label} address saved.`);
        await router.invalidate();
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : `${label} address could not be saved.`);
    } finally {
      setBusy(false);
    }
  }

  async function clear() {
    setBusy(true);
    setMessage("");
    try {
      await save({ data: { kind, address: null } });
      setValues(toFields(null));
      setMessage(`${label} address cleared.`);
      await router.invalidate();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : `${label} address could not be cleared.`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardContent className="flex flex-col gap-4">
        <h2 className="m-0 text-xl font-semibold">{label} address</h2>
        <form className="flex flex-col gap-5" onSubmit={(event) => void submit(event)}>
          <FieldGroup className="grid gap-4 sm:grid-cols-2">
            {fields.map((field) => {
              const id = `account-${kind}-${field.key}`;
              return (
                <Field
                  key={field.key}
                  className={field.key.startsWith("address") ? "sm:col-span-2" : ""}
                >
                  <FieldLabel htmlFor={id}>{field.label}</FieldLabel>
                  <Input
                    id={id}
                    name={field.key}
                    autoComplete={`section-${kind} ${field.autocomplete}`}
                    maxLength={field.max}
                    required={"required" in field && field.required}
                    value={values[field.key]}
                    onChange={(event) => {
                      const value = event.currentTarget.value;
                      setValues((current) => ({ ...current, [field.key]: value }));
                    }}
                    disabled={busy}
                  />
                  {field.key === "country" ? (
                    <FieldDescription>
                      Use a two-letter country code such as NG or US.
                    </FieldDescription>
                  ) : null}
                </Field>
              );
            })}
          </FieldGroup>
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" disabled={busy}>
              Save {label.toLowerCase()} address
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={onCancel ?? (() => void clear())}
            >
              {onCancel ? "Cancel" : `Clear ${label.toLowerCase()} address`}
            </Button>
            {message ? (
              <p role="status" className="m-0 text-sm text-muted-foreground">
                {message}
              </p>
            ) : null}
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
