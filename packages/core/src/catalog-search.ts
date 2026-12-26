type SearchableProduct = {
  title: string;
  description: string;
  variants: ReadonlyArray<{ sku: string }>;
};

type SearchTerm = { text: string; excluded: boolean };

export function catalogSearchTerms(query: string): Array<SearchTerm> {
  const normalized = query
    .toLowerCase()
    .replaceAll(/[\r\n]/g, "")
    .trim();
  if (!normalized) {
    return [];
  }
  const tokens = normalized.match(/-?"[^"]*(?:"|$)|[^\s,+"]+/gu) ?? [];
  const stopwords = new Set(
    "about,an,are,as,at,be,by,com,for,from,how,in,is,it,of,on,or,that,the,this,to,was,what,when,where,who,will,with,www".split(
      ",",
    ),
  );
  const terms = tokens.flatMap((token) => {
    const excluded = token.startsWith("-") && token.length > 1;
    const raw = excluded ? token.slice(1) : token;
    const quoted = raw.startsWith('"') && raw.endsWith('"');
    const text = raw.replaceAll(/^["']+|["']+$/g, "").trim();
    if (!text || (!quoted && !excluded && (/^[a-z-]$/i.test(text) || stopwords.has(text)))) {
      return [];
    }
    return [{ text, excluded }];
  });
  return terms.length === 0 || terms.length > 9 ? [{ text: normalized, excluded: false }] : terms;
}

export function matchesCatalogSearch(
  product: SearchableProduct,
  terms: ReadonlyArray<SearchTerm>,
): boolean {
  const fields = [
    product.title.toLowerCase(),
    product.description.toLowerCase(),
    ...product.variants.map(({ sku }) => sku.toLowerCase()),
  ];
  return terms.every(
    ({ text, excluded }) => fields.some((field) => field.includes(text)) !== excluded,
  );
}

export function catalogSearchRank(
  product: SearchableProduct,
  terms: ReadonlyArray<SearchTerm>,
  query: string,
): number {
  const title = product.title.toLowerCase();
  const description = product.description.toLowerCase();
  const positive = terms.filter(({ excluded }) => !excluded);
  const phrase = query.toLowerCase().trim();
  if (!positive.length) {
    return 0;
  }
  if (!terms.some(({ excluded }) => excluded) && title.includes(phrase)) {
    return 0;
  }
  if (positive.every(({ text }) => title.includes(text))) {
    return 1;
  }
  if (positive.some(({ text }) => title.includes(text))) {
    return 2;
  }
  if (!terms.some(({ excluded }) => excluded) && description.includes(phrase)) {
    return 3;
  }
  return 4;
}
