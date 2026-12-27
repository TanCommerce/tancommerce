const maxWebhookBodyBytes = 1024 * 1024;

export async function readWebhookBody(
  request: Pick<Request, "body">,
  maxBytes = maxWebhookBodyBytes,
): Promise<{ kind: "ok"; bytes: Uint8Array } | { kind: "too_large" } | { kind: "invalid" }> {
  if (!request.body || request.body.locked) {
    return { kind: "invalid" };
  }
  const reader = request.body.getReader();
  const chunks: Array<Uint8Array> = [];
  let length = 0;
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) {
        break;
      }
      const value: unknown = result.value;
      if (!ArrayBuffer.isView(value)) {
        await reader.cancel();
        return { kind: "invalid" };
      }
      length += value.byteLength;
      if (length > maxBytes) {
        await reader.cancel();
        return { kind: "too_large" };
      }
      chunks.push(new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice());
    }
  } catch {
    return { kind: "invalid" };
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { kind: "ok", bytes };
}
