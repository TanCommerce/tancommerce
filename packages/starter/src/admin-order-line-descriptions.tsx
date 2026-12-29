import type { OrderLineDescription } from "tancommerce";

/** Render extension-approved order details as text and authorized download links. */
export function AdminOrderLineDescriptions({
  descriptions,
  orderId,
  lineIndex,
}: {
  descriptions: Array<OrderLineDescription>;
  orderId: string;
  lineIndex: number;
}) {
  if (!descriptions.length) {
    return null;
  }
  return (
    <dl>
      {descriptions.map((description, index) => {
        const attachment = description.attachment;
        const query = attachment
          ? new URLSearchParams({
              orderId,
              lineIndex: String(lineIndex),
              groupId: attachment.groupId,
              fieldKey: attachment.fieldKey,
            }).toString()
          : null;
        return (
          <div key={index}>
            <dt>{description.label}</dt>
            <dd className="whitespace-pre-wrap break-words">
              {query ? (
                <a href={"/admin/order-attachment?" + query}>{description.value}</a>
              ) : (
                description.value
              )}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
