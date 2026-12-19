import { z } from "zod";

export const privateHeaders = {
  "cache-control": "private, no-store",
  "referrer-policy": "no-referrer",
};

const bookmarkKey = "tancommerce-checkout";
const bookmark = z.object({
  version: z.string(),
  requestId: z.uuid(),
  checkoutId: z.string().optional(),
});
type CheckoutBookmark = z.infer<typeof bookmark>;

export function readCheckoutBookmark() {
  try {
    return bookmark.safeParse(JSON.parse(window.sessionStorage.getItem(bookmarkKey) ?? "null"))
      .data;
  } catch {
    return undefined;
  }
}

export function saveCheckoutBookmark(value?: CheckoutBookmark) {
  try {
    if (value) {
      window.sessionStorage.setItem(bookmarkKey, JSON.stringify(value));
    } else {
      window.sessionStorage.removeItem(bookmarkKey);
    }
  } catch {
    // Some browsers disable session storage. The current checkout still works.
  }
}

export class CheckoutRequestError extends Error {
  readonly reason?: string;

  constructor(message: string, reason?: string) {
    super(message);
    this.reason = reason;
  }
}

type CheckoutCommandValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | ReadonlyArray<CheckoutCommandValue>
  | { readonly [key: string]: CheckoutCommandValue };

export async function checkoutCommand<T>(
  name: string,
  input: { readonly [key: string]: CheckoutCommandValue },
  result: z.ZodType<T>,
): Promise<T> {
  const response = await fetch("/api/cms/v1/ops/" + name, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  const body: unknown = await response.json();
  if (!response.ok) {
    const error = z
      .object({
        error: z.object({
          message: z.string(),
          details: z.object({ reason: z.string().optional() }).optional(),
        }),
      })
      .safeParse(body).data?.error;
    throw new CheckoutRequestError(
      error?.message ?? "Checkout could not be updated.",
      error?.details?.reason,
    );
  }
  return z.object({ result }).parse(body).result;
}

export const cancellationResult = z.object({
  checkoutId: z.string(),
  outcome: z.enum(["cancelled", "pending", "payment_detected", "already_completed"]),
});
