type SearchableProduct = {
  title: string;
  description: string;
  sku?: string;
  variants: ReadonlyArray<{ sku: string }>;
};

type SearchTerm = { text: string; excluded: boolean };

function isSearchSeparator(character: string): boolean {
  return /[\s,+]/u.test(character);
}

function isSearchQuote(character: string | undefined): boolean {
  return character === '"' || character === "'";
}

function catalogSearchTokens(value: string): Array<string> {
  const tokens: Array<string> = [];
  let index = 0;
  while (index < value.length) {
    if (isSearchSeparator(value[index] ?? "")) {
      index++;
      continue;
    }
    const start = index;
    if (value[index] === "-" && value[index + 1] === '"') {
      index++;
    }
    if (value[index] === '"') {
      index++;
      while (index < value.length && value[index] !== '"') {
        index++;
      }
      if (index < value.length) {
        index++;
      }
    } else {
      while (
        index < value.length &&
        !isSearchSeparator(value[index] ?? "") &&
        value[index] !== '"'
      ) {
        index++;
      }
    }
    tokens.push(value.slice(start, index));
  }
  return tokens;
}

function trimSearchQuotes(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && isSearchQuote(value[start])) {
    start++;
  }
  while (end > start && isSearchQuote(value[end - 1])) {
    end--;
  }
  return value.slice(start, end).trim();
}

export function catalogSearchTerms(query: string): Array<SearchTerm> {
  const normalized = query
    .toLowerCase()
    .replaceAll(/[\r\n]/g, "")
    .trim();
  if (!normalized) {
    return [];
  }
  const tokens = catalogSearchTokens(normalized);
  const stopwords = new Set(
    "about,an,are,as,at,be,by,com,for,from,how,in,is,it,of,on,or,that,the,this,to,was,what,when,where,who,will,with,www".split(
      ",",
    ),
  );
  const terms = tokens.flatMap((token) => {
    const excluded = token.startsWith("-") && token.length > 1;
    const raw = excluded ? token.slice(1) : token;
    const quoted = raw.startsWith('"') && raw.endsWith('"');
    const text = trimSearchQuotes(raw);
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
    ...(product.sku ? [product.sku.toLowerCase()] : []),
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
