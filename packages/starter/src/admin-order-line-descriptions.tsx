/** Render extension-approved order details as text. */
export function AdminOrderLineDescriptions({
  descriptions,
}: {
  descriptions: Array<{ label: string; value: string }>;
}) {
  if (!descriptions.length) {
    return null;
  }
  return (
    <dl>
      {descriptions.map((description, index) => (
        <div key={index}>
          <dt>{description.label}</dt>
          <dd className="whitespace-pre-wrap break-words">{description.value}</dd>
        </div>
      ))}
    </dl>
  );
}
