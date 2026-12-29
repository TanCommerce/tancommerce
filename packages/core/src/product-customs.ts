// Country codes in the WooCommerce 11.4.1 country list.
const customsCountries = new Set(
  "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW".split(
    " ",
  ),
);

export const productCustomsFields = [
  "customsCommodityCode",
  "customsCountryOfOrigin",
  "customsDescription",
] as const;

export type ProductCustomsField = (typeof productCustomsFields)[number];
export type ProductCustoms = Record<ProductCustomsField, string>;

export function normalizeProductCustomsField(field: ProductCustomsField, value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (typeof value !== "string") {
    throw new TypeError("Enter a text customs value.");
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return "";
  }
  if (field === "customsCommodityCode") {
    if (/^[0-9\p{P}\s]+$/u.test(trimmed)) {
      const digits = trimmed.replaceAll(/[\p{P}\s]/gu, "");
      if (/^[0-9]{6,14}$/.test(digits)) {
        return digits;
      }
    }
    throw new TypeError("Enter 6 to 14 digits, optionally separated by punctuation or spaces.");
  }
  if (field === "customsCountryOfOrigin") {
    const code = trimmed.toUpperCase();
    if (customsCountries.has(code)) {
      return code;
    }
    throw new TypeError("Select a valid country of origin.");
  }
  const text = trimmed.replaceAll(/[\r\n\t ]+/g, " ");
  if (
    Array.from(text).length <= 35 &&
    !/[<>]/u.test(text) &&
    !/[\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/u.test(text) &&
    /^[\u0020-\u007E\p{L}\p{Mn}\p{Mc}\p{N}\p{P}\s]+$/u.test(text)
  ) {
    return text;
  }
  throw new TypeError("Enter up to 35 plain text characters without emoji or special symbols.");
}

export function validateProductCustomsField(field: ProductCustomsField, value: unknown) {
  try {
    normalizeProductCustomsField(field, value);
  } catch (error) {
    return error instanceof TypeError ? error.message : "Enter a valid customs value.";
  }
}

export const productCustomsCsvColumns = {
  "Commodity code (HS code)": "customsCommodityCode",
  "Country of origin": "customsCountryOfOrigin",
  "Customs description": "customsDescription",
} as const satisfies Record<string, ProductCustomsField>;

export function normalizeProductCustoms(input: Partial<ProductCustoms>): ProductCustoms {
  return {
    customsCommodityCode: normalizeProductCustomsField(
      "customsCommodityCode",
      input.customsCommodityCode,
    ),
    customsCountryOfOrigin: normalizeProductCustomsField(
      "customsCountryOfOrigin",
      input.customsCountryOfOrigin,
    ),
    customsDescription: normalizeProductCustomsField(
      "customsDescription",
      input.customsDescription,
    ),
  };
}

export function wooProductCustoms(input: {
  customs_commodity_code?: unknown;
  customs_country_of_origin?: unknown;
  customs_description?: unknown;
}): ProductCustoms {
  return {
    customsCommodityCode: normalizeProductCustomsField(
      "customsCommodityCode",
      input.customs_commodity_code,
    ),
    customsCountryOfOrigin: normalizeProductCustomsField(
      "customsCountryOfOrigin",
      input.customs_country_of_origin,
    ),
    customsDescription: normalizeProductCustomsField(
      "customsDescription",
      input.customs_description,
    ),
  };
}
