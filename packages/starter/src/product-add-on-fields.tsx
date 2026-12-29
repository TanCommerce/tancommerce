import { formatMoney } from "tancommerce/money";
import { Field, FieldLabel } from "./components/ui/field.tsx";
import { Input } from "./components/ui/input.tsx";
import { addOnFieldName } from "./product-add-ons.ts";
import type { ProductAddOnGroups } from "./product-add-ons.ts";
import { ProductImage } from "./product-image.tsx";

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

export function ProductAddOnFields({ groups }: { groups: ProductAddOnGroups }) {
  return groups.map((group) => (
    <div key={group.id} className="flex flex-col gap-4">
      {group.fields.map((field) => {
        if (field.type === "heading") {
          return (
            <h3 key={field.key} className="text-lg font-semibold">
              {field.label}
            </h3>
          );
        }
        const name = addOnFieldName(field.type, group.id, field.key);
        const id = encodeURIComponent(name);
        if (field.type === "checkbox") {
          return (
            <fieldset key={field.key} className="flex flex-col gap-2">
              <legend>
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
              <FieldLabel htmlFor={id}>
                {field.label} ({field.currency})
              </FieldLabel>
              <Input
                id={id}
                name={name}
                type="number"
                min={decimalAmount(field.minAmount, field.currency)}
                max={decimalAmount(field.maxAmount, field.currency)}
                step="any"
                required={field.required}
              />
            </Field>
          );
        }
        if (field.type === "quantity") {
          return (
            <Field key={field.key}>
              <FieldLabel htmlFor={id}>
                {field.label}
                {priceLabel(field.price)}
              </FieldLabel>
              <Input
                id={id}
                name={name}
                type="number"
                min={field.min}
                max={field.max}
                step="1"
                required={field.required}
              />
            </Field>
          );
        }
        if (field.type === "date") {
          return (
            <Field key={field.key}>
              <FieldLabel htmlFor={id}>
                {field.label}
                {priceLabel(field.price)}
              </FieldLabel>
              <Input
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
              <fieldset key={field.key} className="flex flex-col gap-2">
                <legend>
                  {field.label}
                  {field.required ? " (required)" : ""}
                </legend>
                {!field.required && (
                  <label className="flex items-center gap-2">
                    <input
                      type="radio"
                      name={name}
                      value=""
                      defaultChecked={!field.defaultOption}
                    />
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
              <FieldLabel htmlFor={id}>{field.label}</FieldLabel>
              <select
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
            <FieldLabel htmlFor={id}>
              {field.label}
              {priceLabel(field.price)}
            </FieldLabel>
            {field.format === "long" ? (
              <textarea
                id={id}
                name={name}
                required={field.required}
                maxLength={field.maxLength}
                placeholder={field.placeholder}
                className="rounded-md border border-input bg-background p-2 text-foreground"
              />
            ) : (
              <Input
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
      })}
    </div>
  ));
}
