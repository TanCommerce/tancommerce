import { expect, it } from "vite-plus/test";
import { matchShippingTaxRates, matchTaxRates } from "../src/index.ts";
import type { TaxRateCandidate } from "../src/index.ts";

const wooMariaDbRates: ReadonlyArray<TaxRateCandidate> = [
  { id: 1, country: "US", region: "NY", priority: 1, rateBps: 500 },
  {
    id: 2,
    country: "US",
    region: "NY",
    postcodes: ["10001"],
    cities: ["NEW YORK"],
    priority: 1,
    rateBps: 1000,
  },
  { id: 3, country: "US", region: "NY", priority: 2, rateBps: 500, compound: true },
  { id: 5, country: "US", region: "NY", postcodes: ["10001"], priority: 3, rateBps: 0 },
  { id: 6, country: "US", region: "NY", cities: ["NEW YORK"], priority: 4, rateBps: 0 },
  { id: 7, country: "US", region: "NY", postcodes: ["100*"], priority: 5, rateBps: 0 },
  {
    id: 8,
    country: "US",
    region: "NY",
    postcodes: ["10000...10050"],
    priority: 6,
    rateBps: 0,
  },
];

function ids(rates: ReadonlyArray<{ id: number | string }>) {
  return rates.map((rate) => rate.id);
}

it("matches the WooCommerce 11.3.2 database-backed tax-location scenarios", () => {
  const cases = [
    ["postcode and city", "10001", "New York", [2, 3, 5, 6, 7, 8]],
    ["postcode only", "10001", "Albany", [1, 3, 5, 7, 8]],
    ["city only", "10002", "New York", [1, 3, 6, 7, 8]],
    ["wildcard outside range", "10099", "Albany", [1, 3, 7]],
    ["outside postcode and city", "10101", "Albany", [1, 3]],
    ["range lower bound", "10000", "Albany", [1, 3, 7, 8]],
    ["range upper bound", "10050", "Albany", [1, 3, 7, 8]],
  ] as const;

  for (const [name, postcode, city, expected] of cases) {
    expect(
      ids(
        matchTaxRates({
          rates: wooMariaDbRates,
          destination: { country: "us", region: "ny", postcode, city },
        }),
      ),
      name,
    ).toEqual(expected);
  }

  expect(
    matchTaxRates({
      rates: wooMariaDbRates,
      destination: { country: "CA", region: "NY", postcode: "10001", city: "NEW YORK" },
    }),
  ).toEqual([]);
});

it("selects the most specific country and region candidate once per priority", () => {
  const rates: ReadonlyArray<TaxRateCandidate> = [
    { id: 10, country: "", region: "", priority: 1, rateBps: 500 },
    { id: 11, country: "US", region: "NY", priority: 1, rateBps: 1000 },
    { id: 12, country: "US", region: "NY", priority: 2, rateBps: 500, compound: true },
  ];

  expect(ids(matchTaxRates({ rates, destination: { country: "US", region: "NY" } }))).toEqual([
    11, 12,
  ]);
  expect(matchTaxRates({ rates, destination: { country: "", region: "NY" } })).toEqual([]);
});

it("uses tagged matched-location counts to break same-priority ties", () => {
  const rates: ReadonlyArray<TaxRateCandidate> = [
    {
      id: 20,
      country: "US",
      region: "NY",
      postcodes: ["10001", "100*", "101*"],
      priority: 1,
      rateBps: 500,
    },
    {
      id: 21,
      country: "US",
      region: "NY",
      postcodes: ["10001"],
      priority: 1,
      rateBps: 1000,
    },
  ];

  expect(
    ids(matchTaxRates({ rates, destination: { country: "US", region: "NY", postcode: "10001" } })),
  ).toEqual([20]);
});

it("matches normalized alphanumeric postcodes, wildcard rules, and ranges", () => {
  const ukRates: ReadonlyArray<TaxRateCandidate> = [
    { id: "uk-exact", country: "GB", postcodes: ["SW1A 1AA"], priority: 1, rateBps: 100 },
    { id: "uk-wildcard", country: "GB", postcodes: ["SW1A*"], priority: 2, rateBps: 100 },
    {
      id: "uk-range",
      country: "GB",
      postcodes: ["SW1A1A0...SW1A1AZ"],
      priority: 3,
      rateBps: 100,
    },
    { id: "ca-exact", country: "CA", postcodes: ["K1A 0B1"], priority: 1, rateBps: 100 },
    { id: "ca-wildcard", country: "CA", postcodes: ["K1A*"], priority: 2, rateBps: 100 },
    {
      id: "ca-range",
      country: "CA",
      postcodes: ["K1A0B0...K1A0B9"],
      priority: 3,
      rateBps: 100,
    },
  ];

  expect(
    ids(matchTaxRates({ rates: ukRates, destination: { country: "GB", postcode: "sw1a 1aa" } })),
  ).toEqual(["uk-exact", "uk-wildcard", "uk-range"]);
  expect(
    ids(matchTaxRates({ rates: ukRates, destination: { country: "CA", postcode: "k1a-0b1" } })),
  ).toEqual(["ca-exact", "ca-wildcard", "ca-range"]);
});

it("matches a US ZIP+4 address against five-digit ZIP, wildcard, and range rules", () => {
  const rates: ReadonlyArray<TaxRateCandidate> = [
    { id: 1, country: "US", postcodes: ["10001"], priority: 1, rateBps: 100 },
    { id: 2, country: "US", postcodes: ["10000...10050"], priority: 2, rateBps: 100 },
    { id: 3, country: "US", postcodes: ["100*"], priority: 3, rateBps: 100 },
  ];

  expect(
    ids(
      matchTaxRates({
        rates,
        destination: { country: "US", postcode: "10001-1234" },
      }),
    ),
  ).toEqual([1, 2, 3]);
});

it("requires a city when a postcode rule also configures city locations", () => {
  const rates: ReadonlyArray<TaxRateCandidate> = [
    {
      id: 1,
      country: "US",
      postcodes: ["10001"],
      cities: ["New York"],
      priority: 1,
      rateBps: 100,
    },
  ];

  expect(ids(matchTaxRates({ rates, destination: { country: "US", postcode: "10001" } }))).toEqual(
    [],
  );
  expect(
    ids(
      matchTaxRates({
        rates,
        destination: { country: "US", postcode: "10001", city: "new york" },
      }),
    ),
  ).toEqual([1]);
});

it("filters shipping rates after selecting the most specific rate at each priority", () => {
  const rates: ReadonlyArray<TaxRateCandidate> = [
    { id: 1, country: "US", priority: 1, rateBps: 500, shipping: true },
    {
      id: 2,
      country: "US",
      postcodes: ["10001"],
      priority: 1,
      rateBps: 1000,
      shipping: false,
    },
    { id: 3, country: "US", priority: 2, rateBps: 200, shipping: true },
  ];

  expect(ids(matchTaxRates({ rates, destination: { country: "US", postcode: "10001" } }))).toEqual([
    2, 3,
  ]);
  expect(
    ids(matchShippingTaxRates({ rates, destination: { country: "US", postcode: "10001" } })),
  ).toEqual([3]);
});

it("matches only the requested canonical tax class and sorts equal candidates by id", () => {
  const rates: ReadonlyArray<TaxRateCandidate> = [
    { id: 3, country: "US", taxClass: "reduced-rate", priority: 1, rateBps: 500 },
    { id: 2, country: "US", taxClass: "reduced-rate", priority: 1, rateBps: 600 },
    { id: 1, country: "US", taxClass: "", priority: 1, rateBps: 700 },
  ];

  expect(
    ids(
      matchTaxRates({
        rates,
        destination: { country: "US" },
        taxClass: "reduced-rate",
      }),
    ),
  ).toEqual([2]);
  expect(ids(matchTaxRates({ rates, destination: { country: "US" } }))).toEqual([1]);
});

it("fails closed for invalid rate configuration and rejects duplicate identities", () => {
  const invalidRate = { id: 1, country: "US", priority: -1, rateBps: 500 } as TaxRateCandidate;
  expect(() => matchTaxRates({ rates: [invalidRate], destination: { country: "US" } })).toThrow(
    RangeError,
  );
  expect(() =>
    matchTaxRates({
      rates: [{ id: 1, country: "US", priority: 1, rateBps: 500 }],
      destination: { country: "US" },
      taxClass: "Reduced Rate",
    }),
  ).toThrow(TypeError);
  expect(() =>
    matchTaxRates({
      rates: [
        { id: 1, country: "US", priority: 1, rateBps: 500 },
        { id: 1, country: "CA", priority: 2, rateBps: 500 },
      ],
      destination: { country: "US" },
    }),
  ).toThrow("Tax rate ids must be unique");
});
