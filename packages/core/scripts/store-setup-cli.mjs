import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { z } from "zod";
import { runSetupPolicyCli } from "./setup-policy-cli.mjs";

const limit = 1_048_576;
const hash = z.hash("sha256");
const bundleSchema = z.strictObject({
  formatVersion: z.literal(1),
  settings: z.record(z.string(), z.json()),
});
const fieldName = z.string().regex(/^[A-Za-z][A-Za-z0-9]{0,99}$/);
const previewSchema = z.strictObject({
  targetRevision: hash,
  previewToken: hash,
  changed: z.array(fieldName).max(100),
});
const receiptSchema = z.strictObject({
  formatVersion: z.literal(1),
  origin: z.string(),
  bundleHash: hash,
  ...previewSchema.shape,
});

export function storeSetupOrigin(value) {
  const url = new URL(value);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    (url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error("CMS origin must be HTTPS or loopback HTTP, without credentials or a path.");
  }
  return url.origin;
}

const namespaceSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
const shippingBundleSchema = z.strictObject({
  formatVersion: z.literal(1),
  namespace: namespaceSchema,
  zones: z.array(z.json()).max(500),
  methods: z.array(z.json()).max(2000),
});
const classId = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => value === value.trim());
const mappingsSchema = z
  .array(z.strictObject({ sourceId: classId, targetId: classId }))
  .max(2000)
  .refine(
    (items) =>
      new Set(items.map((item) => item.sourceId)).size === items.length &&
      new Set(items.map((item) => item.targetId)).size === items.length,
  );
const shippingPreviewSchema = z.strictObject({
  create: z.int().nonnegative(),
  unchanged: z.int().nonnegative(),
  previewToken: hash,
});
const shippingReceiptSchema = z.strictObject({
  formatVersion: z.literal(1),
  kind: z.literal("shipping"),
  origin: z.string(),
  inputHash: hash,
  ...shippingPreviewSchema.shape,
});

function digest(bundle) {
  return createHash("sha256").update(JSON.stringify(bundle)).digest("hex");
}

async function readLimited(stream) {
  if (!stream) {
    throw new Error("Missing JSON response.");
  }
  const reader = stream.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      size += value.byteLength;
      if (size > limit) {
        throw new Error("JSON exceeds the size limit.");
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function readFileText(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > limit) {
      throw new Error("Input must be a bounded JSON file.");
    }
    const bytes = await file.readFile();
    if (bytes.length > limit) {
      throw new Error("Input exceeds the size limit.");
    }
    return bytes.toString("utf8");
  } finally {
    await file.close();
  }
}

async function readFileJson(path) {
  return JSON.parse(await readFileText(path));
}

async function writeNewText(path, value) {
  const file = await open(path, "wx", 0o600);
  try {
    await file.writeFile(value, "utf8");
  } finally {
    await file.close();
  }
}

async function writeNewJson(path, value) {
  const file = await open(path, "wx", 0o600);
  try {
    await file.writeFile(JSON.stringify(value, null, 2) + "\n", "utf8");
  } finally {
    await file.close();
  }
}

/** Use the host's staff session. The CMS remains responsible for authorization. */
export function createStoreSetupClient({ origin, cookie, request = fetch }) {
  const base = storeSetupOrigin(origin);
  if (!cookie?.trim() || /[\r\n]/.test(cookie)) {
    throw new Error("A CMS staff session cookie is required.");
  }
  async function operation(name, body) {
    const response = await request(`${base}/api/cms/v1/ops/${name}`, {
      method: body ? "POST" : "GET",
      headers: {
        cookie,
        origin: base,
        accept: "application/json",
        ...(body ? { "content-type": "application/json" } : null),
      },
      ...(body ? { body: JSON.stringify(body) } : null),
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new Error(`CMS operation failed (HTTP ${response.status}).`);
    }
    const payload = await readLimited(response.body);
    if (!payload || typeof payload !== "object" || !("result" in payload)) {
      throw new Error("CMS returned an invalid operation response.");
    }
    return payload.result;
  }
  return {
    origin: base,
    requestOperation: operation,
    async export() {
      const result = z
        .object({ bundle: bundleSchema, targetRevision: hash })
        .parse(await operation("tancommerceExportStoreSetup"));
      return result.bundle;
    },
    async preview(value) {
      const bundle = bundleSchema.parse(value);
      const preview = previewSchema.parse(
        await operation("tancommercePreviewStoreSetupImport", { bundle }),
      );
      return { formatVersion: 1, origin: base, bundleHash: digest(bundle), ...preview };
    },
    shipping: {
      async export(namespace) {
        return shippingBundleSchema.parse(
          await operation("tancommerceExportShippingSetup", {
            namespace: namespaceSchema.parse(namespace),
          }),
        );
      },
      async preview(value, mappings) {
        const input = {
          bundle: shippingBundleSchema.parse(value),
          classMappings: mappingsSchema.parse(mappings),
        };
        const preview = shippingPreviewSchema.parse(
          await operation("tancommercePreviewShippingSetupImport", input),
        );
        return {
          formatVersion: 1,
          kind: "shipping",
          origin: base,
          inputHash: digest(input),
          ...preview,
        };
      },
      async apply(value, mappings, saved) {
        const input = {
          bundle: shippingBundleSchema.parse(value),
          classMappings: mappingsSchema.parse(mappings),
        };
        const receipt = shippingReceiptSchema.parse(saved);
        if (receipt.origin !== base || receipt.inputHash !== digest(input)) {
          throw new Error("Preview receipt does not match this origin, bundle and class mappings.");
        }
        return z
          .strictObject({ created: z.int().nonnegative(), unchanged: z.int().nonnegative() })
          .parse(
            await operation("tancommerceImportShippingSetup", {
              ...input,
              previewToken: receipt.previewToken,
            }),
          );
      },
    },
    async apply(value, saved) {
      const bundle = bundleSchema.parse(value);
      const receipt = receiptSchema.parse(saved);
      if (receipt.origin !== base || receipt.bundleHash !== digest(bundle)) {
        throw new Error("Preview receipt does not match this origin and bundle.");
      }
      return z.strictObject({ changed: z.array(fieldName).max(100), targetRevision: hash }).parse(
        await operation("tancommerceImportStoreSetup", {
          bundle,
          targetRevision: receipt.targetRevision,
          previewToken: receipt.previewToken,
        }),
      );
    },
  };
}

export async function runStoreSetupCli(args, env = process.env, output = process.stdout) {
  const usage =
    "Usage: tancommerce store-setup export <bundle.json> | preview <bundle.json> <receipt.json> | apply <bundle.json> <receipt.json> --confirm";
  if (
    (args.length === 1 && ["--help", "-h"].includes(args[0])) ||
    (args.length === 2 && args[0] === "store-setup" && args[1] === "--help")
  ) {
    output.write(
      usage +
        "\nAlso: tancommerce shipping-setup export <namespace> <bundle.json> | preview <bundle.json> <mappings.json> <receipt.json> | apply <bundle.json> <mappings.json> <receipt.json> --confirm.\nAlso: tancommerce tax-classes|coupon-setup|tax-rates export|preview|apply (see store setup guide).\nSet TANCOMMERCE_CMS_ORIGIN and TANCOMMERCE_CMS_COOKIE for a CMS staff session.\n",
    );
    return;
  }
  if (["tax-classes", "coupon-setup", "tax-rates"].includes(args[0])) {
    const client = createStoreSetupClient({
      origin: env.TANCOMMERCE_CMS_ORIGIN,
      cookie: env.TANCOMMERCE_CMS_COOKIE,
    });
    await runSetupPolicyCli(
      args,
      client,
      {
        readFileJson,
        readFileText,
        writeNewJson,
        writeNewText,
        digest,
      },
      output,
    );
    return;
  }
  if (args[0] === "shipping-setup") {
    const [, action, first, second, third, fourth] = args;
    if (!(
      (action === "export" && args.length === 4) ||
      (action === "preview" && args.length === 5) ||
      (action === "apply" && args.length === 6 && fourth === "--confirm")
    )) {
      throw new Error(
        "Usage: tancommerce shipping-setup export <namespace> <bundle.json> | preview <bundle.json> <mappings.json> <receipt.json> | apply <bundle.json> <mappings.json> <receipt.json> --confirm",
      );
    }
    const client = createStoreSetupClient({
      origin: env.TANCOMMERCE_CMS_ORIGIN,
      cookie: env.TANCOMMERCE_CMS_COOKIE,
    });
    if (action === "export") {
      await writeNewJson(second, await client.shipping.export(first));
      output.write("Shipping setup exported. Protect the bundle as merchant data.\n");
    } else if (action === "preview") {
      const receipt = await client.shipping.preview(
        await readFileJson(first),
        await readFileJson(second),
      );
      await writeNewJson(third, receipt);
      output.write(
        `Shipping preview saved. Create: ${receipt.create}; unchanged: ${receipt.unchanged}.\n`,
      );
    } else {
      const result = await client.shipping.apply(
        await readFileJson(first),
        await readFileJson(second),
        await readFileJson(third),
      );
      output.write(
        `Shipping setup applied. Created: ${result.created}; unchanged: ${result.unchanged}.\n`,
      );
    }
    return;
  }
  const [group, action, bundlePath, receiptPath, confirmation] = args;
  const valid =
    group === "store-setup" &&
    bundlePath &&
    ((action === "export" && args.length === 3) ||
      (action === "preview" && receiptPath && args.length === 4) ||
      (action === "apply" && receiptPath && confirmation === "--confirm" && args.length === 5));
  if (!valid) {
    throw new Error(
      "Usage: tancommerce store-setup export <bundle.json> | preview <bundle.json> <receipt.json> | apply <bundle.json> <receipt.json> --confirm",
    );
  }
  const client = createStoreSetupClient({
    origin: env.TANCOMMERCE_CMS_ORIGIN,
    cookie: env.TANCOMMERCE_CMS_COOKIE,
  });
  if (action === "export") {
    await writeNewJson(bundlePath, await client.export());
    output.write("Store setup exported. Protect the bundle as merchant data.\n");
  } else if (action === "preview") {
    const receipt = await client.preview(await readFileJson(bundlePath));
    await writeNewJson(receiptPath, receipt);
    output.write(`Preview saved. Changed fields: ${receipt.changed.join(", ") || "none"}.\n`);
  } else {
    const result = await client.apply(
      await readFileJson(bundlePath),
      await readFileJson(receiptPath),
    );
    output.write(`Store setup applied. Changed fields: ${result.changed.join(", ") || "none"}.\n`);
  }
}
