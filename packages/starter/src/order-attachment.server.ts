import { resolveSession } from "@tanstack/cms-core/server";
import { z } from "zod";
import { starterOrderAdministration } from "./order-administration.server.ts";

type Authorization = Parameters<typeof starterOrderAdministration.authorize>[0];
type Reader = (input: {
  orderId: string;
  lineIndex: number;
  groupId: string;
  fieldKey: string;
  authorize: (input: Pick<Authorization, "transaction" | "orderId">) => boolean | Promise<boolean>;
}) => Promise<{ bytes: Uint8Array; filename: string; mimeType: string }>;
let reader: Reader | undefined;

/** Configure the host's private add-on reader alongside its upload adapter. */
export function configureProductAddOnUploadReader(value?: Reader) {
  reader = value;
}

const inputSchema = z.strictObject({
  orderId: z.string().min(1).max(256),
  lineIndex: z.coerce.number().int().min(0).max(499),
  groupId: z.string().min(1).max(200),
  fieldKey: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),
});

const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };

export async function handleOrderAttachment(request: Request) {
  if (!reader) {
    return new Response(null, { status: 404, headers });
  }
  const params = new URL(request.url).searchParams;
  if ([...params.keys()].length !== new Set(params.keys()).size) {
    return new Response(null, { status: 400, headers });
  }
  const parsed = inputSchema.safeParse(Object.fromEntries(params));
  if (!parsed.success) {
    return new Response(null, { status: 400, headers });
  }
  try {
    await import("./cms.server.ts");
    const session = await resolveSession(request, { fresh: true });
    if (!session.isAuthenticated || !session.user || session.agent || session.scope?.apiKeyId) {
      return new Response(null, { status: 404, headers });
    }
    const file = await reader({
      ...parsed.data,
      authorize: ({ transaction, orderId }) =>
        starterOrderAdministration.authorize({ session, request, transaction, orderId }),
    });
    if (!["image/jpeg", "image/png", "application/pdf"].includes(file.mimeType)) {
      return new Response(null, { status: 404, headers });
    }
    const filename = encodeURIComponent(file.filename).replaceAll(
      /['()*]/g,
      (character) => "%" + character.charCodeAt(0).toString(16).toUpperCase(),
    );
    return new Response(new Uint8Array(file.bytes), {
      headers: {
        ...headers,
        "Content-Type": file.mimeType,
        "Content-Disposition": "attachment; filename*=UTF-8''" + filename,
      },
    });
  } catch {
    return new Response(null, { status: 404, headers });
  }
}
