export function CatalogTaxonomySelect({
  name,
  label,
  options,
  selected,
}: {
  name: "categoryIds" | "tagIds" | "attributeTermIds";
  label: string;
  options: Array<{ id: string; name: string }>;
  selected: ReadonlyArray<string>;
}) {
  const selectedIds = new Set(selected);
  const known = new Set(options.map(({ id }) => id));
  const missing = [...selectedIds].filter((id) => !known.has(id));
  return (
    <details className="shop-taxonomy-filter">
      <summary>
        {label}
        {selectedIds.size > 0 ? ` (${selectedIds.size} selected)` : ""}
      </summary>
      <fieldset>
        <legend>{label}</legend>
        {[
          ...options,
          ...missing.map((id) => ({ id, name: `Unavailable ${label.toLowerCase()}` })),
        ].map(({ id, name: optionName }) => (
          <label key={id}>
            <input type="checkbox" name={name} value={id} defaultChecked={selectedIds.has(id)} />
            {optionName}
          </label>
        ))}
      </fieldset>
    </details>
  );
}
