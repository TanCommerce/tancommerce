import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";
import { CurrencyPresentationContext, PresentedMoney } from "../src/currency-presentation.tsx";
import { SalePrice } from "../src/sale-price.tsx";

it("renders configured prices and sale prices using the same currency presentation", () => {
  const html = renderToStaticMarkup(
    <CurrencyPresentationContext.Provider
      value={{
        position: "right_space",
        decimalSeparator: ",",
        groupSeparator: ".",
        fractionDigits: 2,
      }}
    >
      <SalePrice
        price={{ currency: "EUR", amount: 123_456 }}
        regularPrice={{ currency: "EUR", amount: 150_000 }}
      />
      <PresentedMoney value={{ currency: "EUR", amount: 123_456 }} />
    </CurrencyPresentationContext.Provider>,
  );
  expect(html).toContain("1.234,56 €");
  expect(html).toContain("1.500,00 €");
});

it("formats repeated dynamic suffix prices with the store currency presentation", () => {
  const html = renderToStaticMarkup(
    <CurrencyPresentationContext.Provider
      value={{
        position: "right_space",
        decimalSeparator: ",",
        groupSeparator: ".",
        fractionDigits: 2,
      }}
    >
      <SalePrice
        price={{ currency: "EUR", amount: 12_000 }}
        taxSuffix={{
          template:
            "{price_including_tax} incl / {price_excluding_tax} excl / {price_including_tax}",
          includingTax: { currency: "EUR", amount: 12_000 },
          excludingTax: { currency: "EUR", amount: 10_000 },
        }}
      />
    </CurrencyPresentationContext.Provider>,
  );
  expect(html).toContain("120,00 € incl / 100,00 € excl / 120,00 €");
  expect(html).not.toContain("{price_");
});
