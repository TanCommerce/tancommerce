import {
  catalogAvailabilityStatuses,
  selectedCatalogAvailability,
} from "./catalog-filter-state.ts";
import { collectionSearchParams } from "./catalog-collection-state.ts";
import type { CollectionKey, CollectionSearch } from "./catalog-collection-state.ts";
import type { readCatalogView } from "./catalog-view.ts";

export function CollectionFilters({
  collection,
  search,
  otherParams,
  view,
  onSearch,
}: {
  collection: CollectionKey;
  search: CollectionSearch;
  otherParams: URLSearchParams;
  view: Awaited<ReturnType<typeof readCatalogView>>;
  onSearch?: (query: string) => void;
}) {
  const selected = new Set(search.attributeTermIds ?? []);
  const knownAttributes = new Set(
    view.attributes.flatMap(({ terms }) => terms.map(({ id }) => id)),
  );
  const missingAttributes = [...selected].filter((id) => !knownAttributes.has(id));
  const taxonomyAvailable = view.multiSelectAvailable;
  const stockAvailable = view.stockMultiSelectAvailable;
  const retainedParams = collectionSearchParams(collection, {
    ...search,
    q: "",
    ...(taxonomyAvailable ? { category: "", categoryIds: undefined } : null),
    ...(taxonomyAvailable && view.tagsAvailable ? { tag: "", tagIds: undefined } : null),
    ...(view.attributesAvailable ? { attributeTermIds: undefined } : null),
    ...(stockAvailable ? { availability: undefined } : null),
    page: undefined,
  });
  return (
    <form
      key={JSON.stringify(search)}
      action={`/collections#${collection}`}
      method="get"
      onSubmit={(event) => {
        if (!onSearch) {
          return;
        }
        const params = new URLSearchParams();
        for (const [key, value] of new FormData(event.currentTarget)) {
          if (typeof value === "string") {
            params.append(key, value);
          }
        }
        event.preventDefault();
        onSearch(params.toString());
      }}
    >
      {[...otherParams].map(([name, value], index) => (
        <input key={index} type="hidden" name={name} value={value} />
      ))}
      {[...retainedParams].map(([name, value], index) => (
        <input key={`retained-${index}`} type="hidden" name={name} value={value} />
      ))}
      <label>
        Search
        <input name={`${collection}.q`} defaultValue={search.q} />
      </label>
      {taxonomyAvailable && (
        <CollectionTaxonomyField
          name={`${collection}.categoryIds`}
          label="Categories"
          options={view.categories}
          selected={[...(search.category ? [search.category] : []), ...(search.categoryIds ?? [])]}
        />
      )}
      {taxonomyAvailable && view.tagsAvailable && (
        <CollectionTaxonomyField
          name={`${collection}.tagIds`}
          label="Tags"
          options={view.tags}
          selected={[...(search.tag ? [search.tag] : []), ...(search.tagIds ?? [])]}
        />
      )}
      {view.attributesAvailable &&
        view.attributes.map((attribute) => (
          <fieldset key={attribute.id}>
            <legend>{attribute.name}</legend>
            {attribute.terms.map(({ id, name, count }) => (
              <label key={id}>
                <input
                  type="checkbox"
                  name={`${collection}.attributeTermIds`}
                  value={id}
                  defaultChecked={selected.has(id)}
                />
                {name}
                {count !== undefined ? ` (${count})` : ""}
              </label>
            ))}
          </fieldset>
        ))}
      {view.attributesAvailable && missingAttributes.length > 0 && (
        <CollectionTaxonomyField
          name={`${collection}.attributeTermIds`}
          label="Attributes"
          options={[]}
          selected={missingAttributes}
        />
      )}
      {stockAvailable && (
        <fieldset>
          <legend>Availability</legend>
          {catalogAvailabilityStatuses.map((status) => (
            <label key={status}>
              <input
                type="checkbox"
                name={`${collection}.availability`}
                value={status}
                defaultChecked={selectedCatalogAvailability(search.availability, status)}
              />
              {status === "in-stock"
                ? "In stock"
                : status === "out-of-stock"
                  ? "Out of stock"
                  : "On backorder"}
            </label>
          ))}
        </fieldset>
      )}
      <button type="submit">Apply filters</button>
    </form>
  );
}

function CollectionTaxonomyField({
  name,
  label,
  options,
  selected,
}: {
  name: string;
  label: string;
  options: Array<{ id: string; name: string }>;
  selected: ReadonlyArray<string>;
}) {
  const selectedIds = new Set(selected);
  const known = new Set(options.map(({ id }) => id));
  const missing = [...selectedIds].filter((id) => !known.has(id));
  return (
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
  );
}
