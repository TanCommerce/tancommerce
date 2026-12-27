import { useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { z } from "zod";
import { checkoutCommand } from "./checkout-client.ts";

export const adminDownloadGrantsSchema = z.array(
  z.object({
    grantId: z.string().regex(/^download-[a-f0-9]{64}$/),
    fileName: z.string(),
    authorizedDownloads: z.int().nonnegative(),
    downloadLimit: z.int().nonnegative(),
    expiresAt: z.iso.datetime().nullable(),
    available: z.boolean(),
    revoked: z.boolean(),
    revision: z.int().positive(),
  }),
);

const updateResult = z.object({
  status: z.enum(["updated", "unchanged"]),
  revision: z.int().positive(),
});

export function AdminDownloadAccess({
  orderId,
  grants,
  canEdit,
}: {
  orderId: string;
  grants: z.infer<typeof adminDownloadGrantsSchema>;
  canEdit: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function change(grant: (typeof grants)[number]) {
    setBusy(true);
    try {
      await checkoutCommand(
        "tancommerceSetAdminDownloadAccess",
        {
          orderId,
          grantId: grant.grantId,
          expectedRevision: grant.revision,
          revoked: !grant.revoked,
        },
        updateResult,
      );
      setMessage("Download access updated.");
      await router.invalidate();
    } catch {
      setMessage(
        "Download access could not be changed. Refresh the order and check its eligibility.",
      );
    } finally {
      setBusy(false);
    }
  }
  if (!grants.length) {
    return null;
  }
  return (
    <section aria-labelledby="admin-download-access-title">
      <h3 id="admin-download-access-title">Download access</h3>
      <ul>
        {grants.map((grant) => (
          <li key={grant.grantId}>
            <p>
              {grant.fileName} ·{" "}
              {grant.revoked ? "Revoked" : grant.available ? "Available" : "Unavailable"}
            </p>
            <p>
              {grant.authorizedDownloads} authorized downloads
              {grant.downloadLimit ? ` of ${grant.downloadLimit}` : " (unlimited)"}
              {grant.expiresAt ? ` · Expires ${grant.expiresAt}` : ""}
            </p>
            {canEdit && (
              <button type="button" disabled={busy} onClick={() => void change(grant)}>
                {grant.revoked ? "Restore access" : "Revoke access"}
              </button>
            )}
          </li>
        ))}
      </ul>
      <p role="status">{message}</p>
    </section>
  );
}
