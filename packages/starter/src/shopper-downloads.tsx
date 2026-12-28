import { z } from "zod";

export const shopperDownload = z.object({
  grantId: z.string().regex(/^download-[a-f0-9]{64}$/),
  fileName: z.string(),
  authorizedDownloads: z.int().nonnegative(),
  downloadLimit: z.int().nonnegative(),
  expiresAt: z.iso.datetime().nullable(),
  available: z.boolean(),
});

export function ShopperDownloadList({ items }: { items: Array<z.infer<typeof shopperDownload>> }) {
  return (
    <ul aria-label="Digital downloads">
      {items.map((download) => (
        <li key={download.grantId}>
          {download.available ? (
            <a href={`/api/downloads/${download.grantId}`}>Download {download.fileName}</a>
          ) : (
            <span>{download.fileName} is unavailable</span>
          )}
          <p>
            {download.authorizedDownloads} downloads used
            {download.downloadLimit > 0 ? ` of ${download.downloadLimit}` : " · no download limit"}
            {download.expiresAt ? ` · access expires ${download.expiresAt}` : ""}
          </p>
        </li>
      ))}
    </ul>
  );
}
