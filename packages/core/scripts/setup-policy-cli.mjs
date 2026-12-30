import { z } from "zod";

const hash = z.hash("sha256");
const slug = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]*$/)
  .refine((value) => value !== "standard");
const classes = z.strictObject({
  formatVersion: z.literal(1),
  classes: z
    .array(
      z.strictObject({
        name: z.string().trim().min(1).max(256),
        slug,
        order: z.int().nonnegative().safe(),
      }),
    )
    .max(500)
    .refine((rows) => new Set(rows.map((row) => row.slug)).size === rows.length),
});
const blueprint = z.strictObject({
  schemaVersion: z.literal(1),
  couponEnabled: z.boolean(),
  couponCalculation: z.enum(["independent", "sequential"]),
});
const versions = z.strictObject({
  enabled: z.int().nonnegative().safe(),
  calculation: z.int().nonnegative().safe(),
});
const counts = {
  create: z.int().nonnegative(),
  unchanged: z.int().nonnegative(),
  previewToken: hash,
};
const receiptBase = { formatVersion: z.literal(1), origin: z.string(), inputHash: hash };
const receipts = {
  "tax-classes": z.strictObject({ ...receiptBase, kind: z.literal("tax-classes"), ...counts }),
  "coupon-setup": z.strictObject({
    ...receiptBase,
    kind: z.literal("coupon-setup"),
    versions,
    current: blueprint,
  }),
  "tax-rates": z.strictObject({
    ...receiptBase,
    kind: z.literal("tax-rates"),
    count: z.int().nonnegative(),
  }),
};
const couponResult = z.strictObject({ blueprint, versions });

/** Run staff-only setup operations through the host's CMS authorization boundary. */
export async function runSetupPolicyCli(args, client, files, output) {
  const [kind, action, inputPath, receiptPath, confirm] = args;
  if (!(
    (action === "export" && args.length === 3) ||
    (action === "preview" && args.length === 4) ||
    (action === "apply" && args.length === 5 && confirm === "--confirm")
  )) {
    throw new Error(
      `Usage: tancommerce ${kind} export <file> | preview <file> <receipt.json> | apply <file> <receipt.json> --confirm`,
    );
  }
  const op = client.requestOperation;
  const { readFileJson, readFileText, writeNewJson, writeNewText, digest } = files;
  if (action === "export") {
    if (kind === "tax-classes") {
      await writeNewJson(inputPath, classes.parse(await op("tancommerceExportTaxClasses")));
    } else if (kind === "coupon-setup") {
      const result = couponResult.parse(await op("tancommerceGetCouponSetupBlueprint"));
      await writeNewJson(inputPath, result.blueprint);
    } else {
      const result = z
        .strictObject({ csv: z.string().max(1_048_576), count: z.int().nonnegative() })
        .parse(await op("tancommerceExportTaxRates"));
      await writeNewText(inputPath, result.csv);
    }
    output.write("Setup exported. Protect the file as merchant data.\n");
    return;
  }
  const input =
    kind === "tax-rates"
      ? await readFileText(inputPath)
      : (kind === "tax-classes" ? classes : blueprint).parse(await readFileJson(inputPath));
  const base = { formatVersion: 1, kind, origin: client.origin, inputHash: digest(input) };
  if (action === "preview") {
    let details;
    if (kind === "tax-classes") {
      details = z
        .strictObject(counts)
        .parse(await op("tancommercePreviewTaxClassImport", { bundle: input }));
    } else if (kind === "coupon-setup") {
      const target = couponResult.parse(await op("tancommerceGetCouponSetupBlueprint"));
      details = { versions: target.versions, current: target.blueprint };
    } else {
      const result = await op("tancommercePreviewTaxRateCsv", { csv: input });
      if (result.status !== "ready") {
        throw new Error("Tax-rate CSV is invalid. Correct the file before previewing.");
      }
      details = { count: z.int().nonnegative().parse(result.count) };
    }
    await writeNewJson(receiptPath, receipts[kind].parse({ ...base, ...details }));
    const summary =
      kind === "tax-classes"
        ? `Create: ${details.create}; unchanged: ${details.unchanged}.`
        : kind === "tax-rates"
          ? `Rows: ${details.count}.`
          : "Current coupon policy included in receipt.";
    output.write(`Preview saved. ${summary} Review the input and receipt before applying.\n`);
    return;
  }
  const receipt = receipts[kind].parse(await readFileJson(receiptPath));
  if (receipt.origin !== client.origin || receipt.inputHash !== base.inputHash) {
    throw new Error("Preview receipt does not match this origin and input.");
  }
  if (kind === "tax-classes") {
    const result = z
      .strictObject({ created: z.int().nonnegative(), unchanged: z.int().nonnegative() })
      .parse(
        await op("tancommerceImportTaxClasses", {
          bundle: input,
          previewToken: receipt.previewToken,
        }),
      );
    output.write(
      `Tax classes applied. Created: ${result.created}; unchanged: ${result.unchanged}.\n`,
    );
  } else if (kind === "coupon-setup") {
    couponResult.parse(
      await op("tancommerceImportCouponSetupBlueprint", {
        blueprint: input,
        expectedVersions: receipt.versions,
      }),
    );
    output.write("Coupon policy applied.\n");
  } else {
    const result = await op("tancommerceImportTaxRateCsv", { csv: input, deduplicate: true });
    if (result.status !== "imported") {
      throw new Error("Tax-rate CSV is no longer valid. Preview again.");
    }
    output.write(`Tax rates applied. Created: ${result.count}; unchanged: ${result.unchanged}.\n`);
  }
}
