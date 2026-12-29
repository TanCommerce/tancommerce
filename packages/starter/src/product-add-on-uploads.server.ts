type StageInput = {
  owner: string;
  productId: string;
  groupId: string;
  fieldKey: string;
  file: File;
};
type StageUpload = (input: StageInput) => Promise<{ id: string }>;
let stageUpload: StageUpload | undefined;

/** Configure a host-owned private upload service alongside the pricing extension. */
export function configureProductAddOnUploadStager(stager?: StageUpload) {
  stageUpload = stager;
}

export async function stageAddOnFormUploads(form: FormData, owner: string): Promise<boolean> {
  const entries = [...form.entries()].filter(([name]) => name.startsWith("addOn:file:"));
  for (const [name, file] of entries) {
    if (typeof file !== "string" && file.size === 0 && !file.name) {
      form.set(name, "");
    }
  }
  const selected = [...form.entries()].filter(
    ([name, value]) => name.startsWith("addOn:file:") && value !== "",
  );
  if (!selected.length) {
    return true;
  }
  const productId = form.get("productId");
  if (
    !stageUpload ||
    typeof productId !== "string" ||
    !productId ||
    productId.length > 200 ||
    selected.length > 10 ||
    new Set(entries.map(([name]) => name)).size !== entries.length
  ) {
    return false;
  }
  for (const [name, file] of selected) {
    if (typeof file === "string") {
      return false;
    }
    if (file.size === 0 && !file.name) {
      form.set(name, "");
      continue;
    }
    let identity: unknown;
    try {
      identity = JSON.parse(name.slice("addOn:file:".length));
    } catch {
      return false;
    }
    if (
      !Array.isArray(identity) ||
      identity.length !== 2 ||
      typeof identity[0] !== "string" ||
      !identity[0] ||
      identity[0].length > 200 ||
      typeof identity[1] !== "string" ||
      !/^[A-Za-z0-9_-]{1,80}$/.test(identity[1]) ||
      file.size < 1 ||
      file.size > 5 * 1024 * 1024
    ) {
      return false;
    }
    try {
      const result = await stageUpload({
        owner,
        productId,
        groupId: identity[0],
        fieldKey: identity[1],
        file,
      });
      if (!/^[A-Za-z0-9_-]{43}$/.test(result.id)) {
        return false;
      }
      form.set(name, result.id);
    } catch {
      return false;
    }
  }
  return true;
}

/** Bound multipart parsing before allocating the complete request body. */
export async function readAddOnCartForm(request: Request): Promise<FormData> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().startsWith("multipart/form-data")) {
    return request.formData();
  }
  const limit = 6 * 1024 * 1024;
  const reader = request.body?.getReader();
  if (!reader) {
    throw new Error("Missing form body.");
  }
  const chunks: Array<Uint8Array> = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) {
        break;
      }
      size += chunk.value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new Error("Form is too large.");
      }
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return new Response(bytes, { headers: { "content-type": contentType } }).formData();
}
