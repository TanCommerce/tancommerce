import { createElement, Fragment } from "react";
import { formatMoney } from "tancommerce/money";
import { Field, FieldLabel } from "./components/ui/field.tsx";
import { Input } from "./components/ui/input.tsx";
import { addOnFieldName } from "./product-add-ons.ts";
import type { AddOnDescriptionNode, ProductAddOnGroups } from "./product-add-ons.ts";
import { ProductImage } from "./product-image.tsx";

function descriptionLink(value: string | undefined) {
  if (
    !value ||
    Array.from(value).some(
      (char) => char.charCodeAt(0) <= 32 || char.charCodeAt(0) === 127 || char === "\\",
    )
  ) {
    return undefined;
  }
  if (value.startsWith("/") && !value.startsWith("//")) {
    return value;
  }
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

function descriptionNodes(nodes: ReadonlyArray<AddOnDescriptionNode>): React.ReactNode {
  return nodes.map((node, index) => {
    if (node.type === "text") {
      return <Fragment key={index}>{node.text}</Fragment>;
    }
    const props =
      node.tag === "a" ? { key: index, href: descriptionLink(node.href) } : { key: index };
    return node.tag === "br"
      ? createElement("br", props)
      : createElement(node.tag, props, descriptionNodes(node.children));
  });
}

function priceLabel(
  price: { mode: "flat" | "quantity" | "percentage"; amount: number; currency: string } | undefined,
) {
  if (!price || price.amount === 0) {
    return "";
  }
  if (price.mode === "percentage") {
    return ` (${price.amount / 100}% of merchandise)`;
  }
  return ` (${formatMoney(price)}${price.mode === "quantity" ? " per item" : " per line"})`;
}

function decimalAmount(amount: number, currency: string) {
  const digits =
    new Intl.NumberFormat("en-US", { style: "currency", currency }).resolvedOptions()
      .maximumFractionDigits ?? 2;
  const value = BigInt(amount);
  const scale = 10n ** BigInt(digits);
  return digits
    ? String(value / scale) + "." + String(value % scale).padStart(digits, "0")
    : String(value);
}

type ProductAddOnField = ProductAddOnGroups[number]["fields"][number];

function AddOnControl({
  field,
  groupId,
  descriptionId,
}: {
  field: ProductAddOnField;
  groupId: string;
  descriptionId?: string;
}) {
  const titleClass =
    field.type === "heading"
      ? undefined
      : field.titleStyle === "hidden"
        ? "sr-only"
        : field.titleStyle === "heading"
          ? "text-lg font-semibold"
          : undefined;
  const describedBy = descriptionId ? { "aria-describedby": descriptionId } : {};

  if (field.type === "heading") {
    return (
      <h3 key={field.key} className="text-lg font-semibold">
        {field.label}
      </h3>
    );
  }
  const name = addOnFieldName(field.type, groupId, field.key);
  const id = encodeURIComponent(name);
  if (field.type === "file") {
    return (
      <Field key={field.key}>
        <FieldLabel htmlFor={id} className={titleClass}>
          {field.label}
          {priceLabel(field.price)}
        </FieldLabel>
        <Input
          {...describedBy}
          id={id}
          name={name}
          type="file"
          required={field.required}
          accept={field.mimeTypes.join(",")}
        />
        <span className="text-sm text-muted-foreground">Maximum {field.maxBytes} bytes</span>
      </Field>
    );
  }
  if (field.type === "checkbox") {
    return (
      <fieldset {...describedBy} key={field.key} className="flex flex-col gap-2">
        <legend className={titleClass}>
          {field.label}
          {field.required ? " (required)" : ""}
        </legend>
        {field.options.map((option) => (
          <label key={option.key} className="flex items-center gap-2">
            <input
              type="checkbox"
              name={name}
              value={option.key}
              defaultChecked={field.defaultOptions.includes(option.key)}
            />
            {option.label}
            {priceLabel(option.price)}
          </label>
        ))}
      </fieldset>
    );
  }
  if (field.type === "customer-price") {
    return (
      <Field key={field.key}>
        <FieldLabel htmlFor={id} className={titleClass}>
          {field.label} ({field.currency})
        </FieldLabel>
        {field.titleStyle === "hidden" && <span className="text-sm">{field.currency}</span>}
        <Input
          {...describedBy}
          id={id}
          name={name}
          type="number"
          min={decimalAmount(field.minAmount, field.currency)}
          max={decimalAmount(field.maxAmount, field.currency)}
          defaultValue={
            field.defaultAmount === undefined
              ? undefined
              : decimalAmount(field.defaultAmount, field.currency)
          }
          step="any"
          required={field.required}
        />
      </Field>
    );
  }
  if (field.type === "quantity") {
    return (
      <Field key={field.key}>
        <FieldLabel htmlFor={id} className={titleClass}>
          {field.label}
          {priceLabel(field.price)}
        </FieldLabel>
        {field.titleStyle === "hidden" && priceLabel(field.price) && (
          <span className="text-sm text-muted-foreground">{priceLabel(field.price).trim()}</span>
        )}
        <Input
          {...describedBy}
          id={id}
          name={name}
          type="number"
          min={field.min}
          max={field.max}
          defaultValue={field.defaultQuantity?.toString()}
          step="1"
          required={field.required}
        />
      </Field>
    );
  }
  if (field.type === "date") {
    return (
      <Field key={field.key}>
        <FieldLabel htmlFor={id} className={titleClass}>
          {field.label}
          {priceLabel(field.price)}
        </FieldLabel>
        {field.titleStyle === "hidden" && priceLabel(field.price) && (
          <span className="text-sm text-muted-foreground">{priceLabel(field.price).trim()}</span>
        )}
        <Input
          {...describedBy}
          id={id}
          name={name}
          type="date"
          required={field.required}
          min={field.minDate}
          max={field.maxDate}
        />
      </Field>
    );
  }
  if (field.type === "choice") {
    if (field.display === "radio" || field.display === "images") {
      return (
        <fieldset {...describedBy} key={field.key} className="flex flex-col gap-2">
          <legend className={titleClass}>
            {field.label}
            {field.required ? " (required)" : ""}
          </legend>
          {!field.required && (
            <label className="flex items-center gap-2">
              <input type="radio" name={name} value="" defaultChecked={!field.defaultOption} />
              None
            </label>
          )}
          {field.options.map((option) => (
            <label key={option.key} className="flex items-center gap-2">
              <input
                type="radio"
                name={name}
                value={option.key}
                required={field.required}
                defaultChecked={field.defaultOption === option.key}
              />
              {field.display === "images" && option.image && (
                <ProductImage
                  src={option.image}
                  alt=""
                  width={96}
                  className="size-24 rounded-md object-cover"
                />
              )}
              {option.label}
              {priceLabel(option.price)}
            </label>
          ))}
        </fieldset>
      );
    }
    return (
      <Field key={field.key}>
        <FieldLabel htmlFor={id} className={titleClass}>
          {field.label}
        </FieldLabel>
        <select
          {...describedBy}
          id={id}
          name={name}
          required={field.required}
          defaultValue={field.defaultOption ?? ""}
          className="rounded-md border border-input bg-background p-2 text-foreground"
        >
          <option value="">Choose an option</option>
          {field.options.map((option) => (
            <option key={option.key} value={option.key}>
              {option.label}
              {priceLabel(option.price)}
            </option>
          ))}
        </select>
      </Field>
    );
  }
  return (
    <Field key={field.key}>
      <FieldLabel htmlFor={id} className={titleClass}>
        {field.label}
        {priceLabel(field.price)}
      </FieldLabel>
      {field.titleStyle === "hidden" && priceLabel(field.price) && (
        <span className="text-sm text-muted-foreground">{priceLabel(field.price).trim()}</span>
      )}
      {field.format === "long" ? (
        <textarea
          {...describedBy}
          id={id}
          name={name}
          required={field.required}
          maxLength={field.maxLength}
          placeholder={field.placeholder}
          className="rounded-md border border-input bg-background p-2 text-foreground"
        />
      ) : (
        <Input
          {...describedBy}
          id={id}
          name={name}
          type={field.restriction === "email" ? "email" : "text"}
          required={field.required}
          maxLength={field.maxLength}
          placeholder={field.placeholder}
        />
      )}
    </Field>
  );
}

export function ProductAddOnFields({ groups }: { groups: ProductAddOnGroups }) {
  return groups.map((group) => (
    <div key={group.id} className="flex flex-col gap-4">
      {group.fields.map((field) => {
        const descriptionId = field.description
          ? "add-on-description-" + encodeURIComponent(JSON.stringify([group.id, field.key]))
          : undefined;
        return (
          <div key={field.key} className="flex flex-col gap-1">
            <AddOnControl field={field} groupId={group.id} descriptionId={descriptionId} />
            {descriptionId && (
              <div id={descriptionId} className="text-sm text-muted-foreground">
                {field.descriptionContent
                  ? descriptionNodes(field.descriptionContent)
                  : field.description}
              </div>
            )}
          </div>
        );
      })}
    </div>
  ));
}
