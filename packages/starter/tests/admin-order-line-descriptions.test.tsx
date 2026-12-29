import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";
import { AdminOrderLineDescriptions } from "../src/admin-order-line-descriptions.tsx";

it("renders purchased extension details as escaped text", () => {
  const html = renderToStaticMarkup(
    <AdminOrderLineDescriptions
      orderId="order"
      lineIndex={0}
      descriptions={[{ label: "engraving", value: "<script>text</script>" }]}
    />,
  );
  expect(html).toContain("&lt;script&gt;text&lt;/script&gt;");
  expect(html).not.toContain("<script>");
  expect(
    renderToStaticMarkup(
      <AdminOrderLineDescriptions descriptions={[]} orderId="order" lineIndex={0} />,
    ),
  ).toBe("");
});

it("links uploaded files through the staff order route without exposing storage IDs", () => {
  const html = renderToStaticMarkup(
    <AdminOrderLineDescriptions
      orderId="order 1"
      lineIndex={2}
      descriptions={[
        {
          label: "Artwork",
          value: "art.png",
          attachment: { extensionId: "product-add-ons", groupId: "gift", fieldKey: "art" },
        },
      ]}
    />,
  );
  expect(html).toContain("/admin/order-attachment?");
  expect(html).toContain("orderId=order+1");
  expect(html).toContain("lineIndex=2");
});
