import { expect, it } from "vite-plus/test";
import { resolveDigitalDownloadQuantity } from "../src/download-settings.ts";

it("keeps existing per-file limits and scales only explicit per-unit limits", () => {
  const settings = {
    files: [{ assetId: "private", name: "Manual.pdf" }],
    downloadLimit: 3,
    expiryDays: 0,
  };
  expect(resolveDigitalDownloadQuantity(settings, {}, 4)?.downloadLimit).toBe(3);
  expect(
    resolveDigitalDownloadQuantity(settings, { downloadLimitPerUnit: true }, 4)?.downloadLimit,
  ).toBe(12);
  expect(
    resolveDigitalDownloadQuantity(
      { ...settings, downloadLimit: 0 },
      { downloadLimitPerUnit: true },
      4,
    )?.downloadLimit,
  ).toBe(0);
  expect(
    resolveDigitalDownloadQuantity(
      { ...settings, downloadLimit: 100_000 },
      { downloadLimitPerUnit: true },
      2,
    ),
  ).toBeNull();
  expect(resolveDigitalDownloadQuantity(settings, { downloadLimitPerUnit: "true" }, 4)).toBeNull();
  expect(resolveDigitalDownloadQuantity(settings, {}, 0)).toBeNull();
});
