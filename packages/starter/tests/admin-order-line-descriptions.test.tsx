import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";
import { AdminOrderLineDescriptions } from "../src/admin-order-line-descriptions.tsx";

it("renders purchased extension details as escaped text", () => {
  const html = renderToStaticMarkup(
    <AdminOrderLineDescriptions
      descriptions={[{ label: "engraving", value: "<script>text</script>" }]}
    />,
  );
  expect(html).toContain("&lt;script&gt;text&lt;/script&gt;");
  expect(html).not.toContain("<script>");
  expect(renderToStaticMarkup(<AdminOrderLineDescriptions descriptions={[]} />)).toBe("");
});
