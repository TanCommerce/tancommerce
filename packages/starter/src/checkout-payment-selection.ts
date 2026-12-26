export function checkoutPaymentSelection(
  choices: ReadonlyArray<{ id: string; kind: "provider" | "stripe" | "offline" }>,
  requireSelection: boolean,
) {
  const first = choices[0];
  return {
    autoStart: !requireSelection && choices.length === 1 && first?.kind !== "offline",
    selectedId: requireSelection ? "" : (first?.id ?? ""),
  };
}
