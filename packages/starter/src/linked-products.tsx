import { Link } from "@tanstack/react-router";

export type LinkedProduct = { id: string; title: string };

/** Render links supplied by the public catalog projection. */
export function LinkedProducts({
  title,
  products = [],
}: {
  title: string;
  products?: ReadonlyArray<LinkedProduct>;
}) {
  if (!products.length) {
    return null;
  }
  return (
    <section className="flex flex-col gap-3" aria-label={title}>
      <h2 className="m-0 text-xl font-semibold">{title}</h2>
      <ul className="m-0 flex list-none flex-wrap gap-3 p-0">
        {products.map((product) => (
          <li key={product.id}>
            <Link
              className="underline"
              to="/products/$productId"
              params={{ productId: product.id }}
            >
              {product.title}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Keep cart items and duplicate recommendations out of the cross-sell list. */
export function selectCrossSells(
  cartIds: ReadonlyArray<string>,
  recommendations: ReadonlyArray<LinkedProduct>,
): Array<LinkedProduct> {
  const seen = new Set(cartIds);
  return recommendations.filter(({ id }) => {
    if (seen.has(id)) {
      return false;
    }
    seen.add(id);
    return true;
  });
}
