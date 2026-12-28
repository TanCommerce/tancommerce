import type { CatalogAttribute } from "tancommerce/catalog";

export function ProductDescriptiveAttributes({
  attributes,
}: {
  attributes: Array<CatalogAttribute>;
}) {
  if (!attributes.length) {
    return null;
  }
  return (
    <dl className="grid gap-2">
      {attributes.map((attribute) => (
        <div key={attribute.id}>
          <dt className="font-medium">{attribute.name}</dt>
          <dd className="text-muted-foreground">
            {attribute.terms.map((term) => term.name).join(", ")}
          </dd>
        </div>
      ))}
    </dl>
  );
}
