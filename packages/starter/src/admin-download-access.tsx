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
  canRegenerate,
}: {
  orderId: string;
  grants: z.infer<typeof adminDownloadGrantsSchema>;
  canEdit: boolean;
  canRegenerate: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  async function regenerate() {
    if (!confirmed || busy) {
      return;
    }
    setBusy(true);
    try {
      await checkoutCommand(
        "tancommerceRegenerateAdminDownloadPermissions",
        { orderId, confirmReplace: true },
        z.object({
          status: z.literal("regenerated"),
          created: z.int(),
          retained: z.int(),
          revoked: z.int(),
        }),
      );
      setConfirmed(false);
      setMessage("Download permissions regenerated.");
      await router.invalidate();
    } catch {
      setMessage("Download permissions could not be regenerated. Refresh and review the order.");
    } finally {
      setBusy(false);
    }
  }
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
  if (!grants.length && !canRegenerate) {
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
      {canRegenerate && (
        <div>
          <label>
            <input
              type="checkbox"
              checked={confirmed}
              disabled={busy}
              onChange={(event) => setConfirmed(event.currentTarget.checked)}
            />
            Replace permissions with current product files. Existing usage and revocations are
            retained.
          </label>
          <button type="button" disabled={busy || !confirmed} onClick={() => void regenerate()}>
            Regenerate download permissions
          </button>
        </div>
      )}
      <p role="status">{message}</p>
    </section>
  );
}
