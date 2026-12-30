import { z } from "zod";

export const digitalDownloadFileSchema = z.strictObject({
  assetId: z
    .string()
    .trim()
    .min(1)
    .max(512)
    .refine(
      (value) => !/^[a-z][a-z0-9+.-]*:/i.test(value),
      "Use a host-owned opaque asset ID, not a URL.",
    ),
  name: z
    .string()
    .trim()
    .min(1)
    .max(180)
    .refine((value) => !/[\\/\r\n\0]/.test(value), "Enter a file name without a path."),
});

export const MAX_DIGITAL_DOWNLOAD_FILES = 20;

export const digitalDownloadFilesSchema = z
  .array(digitalDownloadFileSchema)
  .max(MAX_DIGITAL_DOWNLOAD_FILES)
  .superRefine((files, context) => {
    const assetIds = files.map(({ assetId }) => assetId);
    if (new Set(assetIds).size !== assetIds.length) {
      context.addIssue({ code: "custom", message: "Each host asset ID can appear only once." });
    }
  });

export const digitalDownloadSettingsSchema = z.strictObject({
  files: digitalDownloadFilesSchema,
  downloadLimit: z.int().min(0).max(100_000),
  expiryDays: z.int().min(0).max(36_500),
});

export const checkoutDownloadSnapshotSchema = z.strictObject({
  productId: z.string().min(1).max(256),
  variantId: z.string().min(1).max(256),
  quantity: z.int().positive().safe(),
  files: digitalDownloadFilesSchema,
  downloadLimit: z.int().min(0).max(100_000),
  expiryDays: z.int().min(0).max(36_500),
});

export type DigitalDownloadSettings = z.infer<typeof digitalDownloadSettingsSchema>;
export type CheckoutDownloadSnapshot = z.infer<typeof checkoutDownloadSnapshotSchema>;

const emptyObject = (value: unknown) =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.keys(value).length === 0;

type DigitalDownloadSettingsDocument = {
  downloadFiles?: unknown;
  downloadLimit?: unknown;
  downloadExpiryDays?: unknown;
};

export function parseDigitalDownloadSettings(value: unknown): DigitalDownloadSettings | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const document = value as DigitalDownloadSettingsDocument;
  const parsed = digitalDownloadSettingsSchema.safeParse({
    files:
      document.downloadFiles === undefined ||
      document.downloadFiles === null ||
      emptyObject(document.downloadFiles)
        ? []
        : document.downloadFiles,
    downloadLimit: document.downloadLimit ?? 0,
    expiryDays: document.downloadExpiryDays ?? 0,
  });
  return parsed.success ? parsed.data : null;
}

/** Apply a merchant's optional per-unit limit after selecting the product or variant settings. */
export function resolveDigitalDownloadQuantity(
  settings: DigitalDownloadSettings,
  document: { downloadLimitPerUnit?: unknown },
  quantity: number,
): DigitalDownloadSettings | null {
  const perUnit = document.downloadLimitPerUnit;
  if (
    (perUnit !== undefined && perUnit !== null && typeof perUnit !== "boolean") ||
    !Number.isSafeInteger(quantity) ||
    quantity < 1
  ) {
    return null;
  }
  const limit =
    perUnit === true && settings.downloadLimit > 0
      ? settings.downloadLimit * quantity
      : settings.downloadLimit;
  if (!Number.isSafeInteger(limit) || limit > 100_000) {
    return null;
  }
  return { ...settings, downloadLimit: limit };
}
