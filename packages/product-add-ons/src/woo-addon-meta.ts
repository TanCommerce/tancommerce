import { importWooAddOnFields } from "./woo-import.ts";

const maxBytes = 1_048_576;
const decoder = new TextDecoder("utf-8", { fatal: true });
type MetadataValue =
  | string
  | number
  | boolean
  | null
  | Array<MetadataValue>
  | { [key: string]: MetadataValue };

function fail(): never {
  throw new Error("Unsupported or malformed WooCommerce metadata.");
}

/** Decode a CSV cell without instantiating PHP objects or following references. */
function decodePhpArray(text: string): MetadataValue {
  const bytes = new TextEncoder().encode(text);
  let offset = 0;
  let entries = 0;
  function expect(value: string) {
    for (const character of value) {
      if (bytes[offset++] !== character.charCodeAt(0)) {
        fail();
      }
    }
  }
  function until(delimiter: number) {
    const start = offset;
    while (offset < bytes.length && bytes[offset] !== delimiter) {
      offset++;
    }
    if (offset === bytes.length || offset - start > 100) {
      return fail();
    }
    const value = decoder.decode(bytes.subarray(start, offset));
    offset++;
    return value;
  }
  function count(value: string) {
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
      return fail();
    }
    return Number(value);
  }
  function read(depth: number): MetadataValue {
    if (depth > 16 || ++entries > 10_000) {
      return fail();
    }
    const type = String.fromCharCode(bytes[offset++]);
    if (type === "N") {
      expect(";");
      return null;
    }
    expect(":");
    if (type === "s") {
      const length = count(until(58));
      expect('"');
      if (length > bytes.length - offset) {
        return fail();
      }
      const value = decoder.decode(bytes.subarray(offset, offset + length));
      offset += length;
      expect('";');
      return value;
    }
    if (type === "i" || type === "b" || type === "d") {
      const value = until(59);
      if (type === "b") {
        return value === "0" ? false : value === "1" ? true : fail();
      }
      if (!(type === "i" ? /^-?\d+$/ : /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/).test(value)) {
        return fail();
      }
      const number = Number(value);
      return Number.isFinite(number) && (type !== "i" || Number.isSafeInteger(number))
        ? number
        : fail();
    }
    if (type !== "a") {
      return fail();
    }
    const length = count(until(58));
    if (length > 10_000) {
      return fail();
    }
    expect("{");
    const pairs: Array<[string | number, MetadataValue]> = [];
    const keys = new Set<string>();
    for (let i = 0; i < length; i++) {
      const key = read(depth + 1);
      if (
        (typeof key !== "string" && !(typeof key === "number" && Number.isSafeInteger(key))) ||
        ["__proto__", "prototype", "constructor"].includes(String(key)) ||
        keys.has(String(key))
      ) {
        return fail();
      }
      keys.add(String(key));
      pairs.push([key, read(depth + 1)]);
    }
    expect("}");
    return pairs.every(([key], index) => key === index)
      ? pairs.map(([, value]) => value)
      : Object.fromEntries(pairs);
  }
  const value = read(0);
  return offset === bytes.length ? value : fail();
}

/**
 * Convert a decoded Meta: _product_addons CSV cell containing REST-shaped
 * JSON or PHP scalar/array data. Unsupported field shapes require manual review.
 */
export function importWooAddOnMeta(
  cell: string,
  options: Parameters<typeof importWooAddOnFields>[1],
) {
  if (new TextEncoder().encode(cell).byteLength > maxBytes) {
    throw new Error("WooCommerce metadata exceeds the supported size.");
  }
  const text = cell.trim();
  if (text.startsWith("a:")) {
    const input = decodePhpArray(text);
    // WordPress metadata can store boolean and integer settings as strings.
    const normalize = (value: MetadataValue): MetadataValue => {
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        return value;
      }
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => {
          if (
            [
              "required",
              "description_enable",
              "placeholder_enable",
              "restrictions",
              "adjust_price",
              "visibility",
            ].includes(key) &&
            (item === 0 || item === 1 || item === "0" || item === "1")
          ) {
            return [key, item === 1 || item === "1"];
          }
          if (
            ["id", "position", "image"].includes(key) &&
            typeof item === "string" &&
            /^\d+$/.test(item) &&
            Number.isSafeInteger(Number(item))
          ) {
            return [key, Number(item)];
          }
          if (key === "options" && Array.isArray(item)) {
            return [key, item.map(normalize)];
          }
          return [key, item];
        }),
      );
    };
    return importWooAddOnFields(Array.isArray(input) ? input.map(normalize) : input, options);
  }
  const input: unknown = JSON.parse(text);
  return importWooAddOnFields(input, options);
}
